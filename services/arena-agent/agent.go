package main

import (
	"arena-agent/internal/release"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/net/websocket"
)

type agent struct {
	updates     *updater
	programs    *programStore
	updating    bool
	ctx         context.Context
	cfg         config
	key         ssh.PublicKey
	slots       chan struct{}
	mu          sync.Mutex
	failures    map[string][]time.Time
	programBusy bool
}

func newAgent(ctx context.Context, c config, key ssh.PublicKey) *agent {
	return &agent{ctx: ctx, cfg: c, key: key, slots: make(chan struct{}, 8), failures: map[string][]time.Time{}}
}

func (a *agent) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
	if r.Method != "GET" || r.URL.RawQuery != "" || r.URL.ForceQuery || r.URL.RawPath != "" {
		http.NotFound(w, r)
		return
	}
	if r.URL.Path == "/health" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = io.WriteString(w, "Arena Agent v1\n")
		return
	}
	if r.URL.Path != "/v1/session" {
		http.NotFound(w, r)
		return
	}
	if len(r.Header.Values("Origin")) != 1 || !slices.Contains(a.cfg.Origins, r.Header.Get("Origin")) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") || r.Header.Get("Sec-WebSocket-Version") != "13" || r.Header.Get("Sec-WebSocket-Key") == "" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	a.mu.Lock()
	if a.updating || a.programBusy {
		a.mu.Unlock()
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	select {
	case a.slots <- struct{}{}:
		a.mu.Unlock()
		defer func() { <-a.slots }()
	default:
		a.mu.Unlock()
		w.WriteHeader(429)
		return
	}
	websocket.Handler(a.serve).ServeHTTP(w, r)
}

type wire struct {
	kind byte
	data []byte
}

var input = websocket.Codec{Unmarshal: func(data []byte, kind byte, dst any) error {
	if kind != websocket.TextFrame && kind != websocket.BinaryFrame {
		return errors.New("unexpected message")
	}
	*dst.(*wire) = wire{kind, data}
	return nil
}}

func parse(b []byte, v any) bool {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	return dec.Decode(v) == nil && dec.Decode(new(any)) == io.EOF
}

type login struct {
	Type     string `json:"type"`
	User     string `json:"user"`
	Password string `json:"password"`
}

func (a *agent) admit(user string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	// Only an allowlisted name may consume a slot in this map.
	if !slices.Contains(a.cfg.Users, user) {
		return false
	}
	now := time.Now()
	attempts := slices.DeleteFunc(a.failures[user], func(t time.Time) bool { return now.Sub(t) > time.Minute })
	if len(attempts) >= 5 {
		return false
	}
	a.failures[user] = append(attempts, now)
	return true
}
func (a *agent) authenticated(user string) {
	a.mu.Lock()
	delete(a.failures, user)
	a.mu.Unlock()
}

// The destination and the public key come exclusively from the NUC's local
// administrator. No remote addresses, port forwarding or host-key prompts.
func (a *agent) login(ctx context.Context, auth login) (*ssh.Client, error) {
	if auth.Type != "login" || len(auth.Password) == 0 || len(auth.Password) > 1024 || !a.admit(auth.User) {
		return nil, errors.New("denied")
	}
	address := net.JoinHostPort("127.0.0.1", strconv.Itoa(a.cfg.SSHPort))
	dial := net.Dialer{Timeout: 5 * time.Second}
	raw, err := dial.DialContext(ctx, "tcp", address)
	if err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, func() { _ = raw.Close() })
	defer stop()
	_ = raw.SetDeadline(time.Now().Add(10 * time.Second))
	config := &ssh.ClientConfig{User: auth.User, HostKeyCallback: ssh.FixedHostKey(a.key), HostKeyAlgorithms: []string{a.key.Type()},
		Auth: []ssh.AuthMethod{ssh.Password(auth.Password)}}
	conn, channels, requests, err := ssh.NewClientConn(raw, address, config)
	if err != nil {
		_ = raw.Close()
		return nil, err
	}
	_ = raw.SetDeadline(time.Time{})
	a.authenticated(auth.User)
	return ssh.NewClient(conn, channels, requests), nil
}

type session struct {
	ctx     context.Context
	cancel  context.CancelFunc
	ws      *websocket.Conn
	client  *ssh.Client
	config  config
	writer  sync.Mutex
	mu      sync.Mutex
	shell   *terminal
	monitor *job
	command *job
}

func (s *session) send(v any) error {
	s.writer.Lock()
	defer s.writer.Unlock()
	if s.ctx.Err() != nil {
		return s.ctx.Err()
	}
	_ = s.ws.SetWriteDeadline(time.Now().Add(4 * time.Second))
	var err error
	if data, ok := v.([]byte); ok {
		err = websocket.Message.Send(s.ws, data)
	} else {
		err = websocket.JSON.Send(s.ws, v)
	}
	if err != nil {
		s.cancel()
	}
	return err
}
func (s *session) event(kind, status string) {
	_ = s.send(map[string]string{"type": kind, "state": status})
}

func (a *agent) serve(ws *websocket.Conn) {
	ctx, cancel := context.WithCancel(a.ctx)
	defer cancel()
	s := &session{ctx: ctx, cancel: cancel, ws: ws, config: a.cfg}
	ws.MaxPayloadBytes = 2048
	_ = ws.SetDeadline(time.Now().Add(12 * time.Second))
	var head wire
	var auth login
	if input.Receive(ws, &head) != nil || head.kind != websocket.TextFrame || !parse(head.data, &auth) {
		s.event("connection", "invalid")
		return
	}
	clear(head.data)
	client, err := a.login(ctx, auth)
	benchAllowed := slices.Contains(a.cfg.HeavyLeftUsers, auth.User)
	programAllowed := a.programs != nil && slices.Contains(a.cfg.ProgramUsers, auth.User)
	auth = login{}
	if err != nil {
		s.event("connection", "denied")
		return
	}
	s.client = client
	defer client.Close()
	_ = ws.SetDeadline(time.Time{})
	ws.MaxPayloadBytes = 32 << 10
	cleanup := context.AfterFunc(ctx, func() {
		_ = client.Close()
		_ = ws.SetDeadline(time.Now())
	})
	defer cleanup()
	go func() { _ = client.Wait(); cancel() }()

	actions := []map[string]string{}
	for _, c := range a.cfg.Shortcuts {
		actions = append(actions, map[string]string{"id": c.ID, "name": c.Name})
	}
	ready := map[string]any{"type": "ready", "version": 1, "agent": a.updates.info(), "buses": append([]string{}, a.cfg.Buses...), "shortcuts": actions}
	if programAllowed {
		ready["programs"] = true
		ready["programSigner"] = release.Fingerprint(a.programs.key)
	}
	if benchAllowed {
		ready["heavyLeft"] = true
	}
	if s.send(ready) != nil {
		return
	}
	defer s.cancel()
	first := true
	for {
		_ = ws.SetReadDeadline(time.Now().Add(90 * time.Second))
		var msg wire
		if input.Receive(ws, &msg) != nil || ctx.Err() != nil {
			return
		}
		// Only a strict ping may precede channel selection. Once any other
		// request has been received this connection cannot change channels.
		if first {
			if q, ok := readProgramRequest(msg); ok {
				if q.Type == "ping" {
					s.event("connection", "pong")
					continue
				}
				if !programAllowed {
					s.event("program", "disabled")
					return
				}
				a.servePrograms(s, q)
				return
			}
			if benchAllowed && firstBenchMessage(msg) == "bench" {
				s.serveBench(msg.data)
				return
			}
			first = false
		}
		if msg.kind == websocket.BinaryFrame {
			if !s.writeTerminal(msg.data) {
				s.event("terminal", "closed")
			}
			continue
		}
		var op operation
		if len(msg.data) <= 2048 && parse(msg.data, &op) {
			if op.Type == "update.begin" {
				a.update(s, op.Release)
				return
			}
			if op.Release == nil && s.handle(op) {
				continue
			}
		}
		s.event("connection", "invalid")
		return
	}
}

type operation struct {
	Release *release.Manifest `json:"release,omitempty"`
	Type    string            `json:"type"`
	Buses   []string          `json:"buses,omitempty"`
	ID      string            `json:"id,omitempty"`
	Cols    int               `json:"cols,omitempty"`
	Rows    int               `json:"rows,omitempty"`
}

func (s *session) handle(op operation) bool {
	switch op.Type {
	case "ping":
		s.event("connection", "pong")
	case "terminal.open":
		s.openTerminal(op.Cols, op.Rows)
	case "terminal.resize":
		s.resize(op.Cols, op.Rows)
	case "terminal.close":
		s.closeTerminal()
	case "can.start":
		s.startMonitor(op.Buses)
	case "can.stop":
		s.stopJob(&s.monitor)
	case "shortcut.run":
		s.runShortcut(op.ID)
	case "shortcut.stop":
		s.stopJob(&s.command)
	default:
		return false
	}
	return true
}
