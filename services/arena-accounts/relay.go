package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"golang.org/x/net/websocket"
)

// The site carries the same ordered, bounded messages as the direct connection.
// Only the two existing Arena protocols are exposed, never upstream HTTP URLs.
type siteChannel struct{ *websocket.Conn }

type siteFrame struct {
	bytes []byte
	text  bool
}

var siteCodec = websocket.Codec{
	Unmarshal: func(data []byte, kind byte, dst any) error {
		frame := dst.(*siteFrame)
		if kind != websocket.TextFrame && kind != websocket.BinaryFrame {
			return errors.New("unexpected channel frame")
		}
		if len(data) > len(frame.bytes) {
			return io.ErrShortBuffer
		}
		frame.bytes = frame.bytes[:copy(frame.bytes, data)]
		frame.text = kind == websocket.TextFrame
		return nil
	},
}

func (c siteChannel) ReadDataChannel(dst []byte) (int, bool, error) {
	f := siteFrame{bytes: dst}
	if err := siteCodec.Receive(c.Conn, &f); err != nil {
		return 0, false, err
	}
	return len(f.bytes), f.text, nil
}
func (c siteChannel) WriteDataChannel(data []byte, text bool) (int, error) {
	var message any = data
	if text {
		message = string(data)
	}
	if err := websocket.Message.Send(c.Conn, message); err != nil {
		return 0, err
	}
	return len(data), nil
}

func (g *gateway) siteChannel(w http.ResponseWriter, r *http.Request) {
	// WebSocket handshakes use GET and cannot supply custom CSRF headers.
	// Require an exact, non-empty origin even on an authenticated connection.
	if r.Header.Get("Origin") != g.origin || r.URL.RawQuery != "" || r.URL.ForceQuery ||
		r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		denied(w)
		return
	}
	m, err := g.session(r)
	if err != nil {
		unavailable(w)
		return
	}
	if m.ID == 0 {
		unauthorized(w)
		return
	}
	access := "view"
	switch r.PathValue("kind") {
	case "file":
	case "workspace":
		access = "workspace"
	default:
		http.NotFound(w, r)
		return
	}
	if !m.allows(access) {
		denied(w)
		return
	}
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") || r.Header.Get("Sec-WebSocket-Version") != "13" || r.Header.Get("Sec-WebSocket-Key") == "" {
		bad(w)
		return
	}
	if _, ok := w.(http.Hijacker); !ok {
		unavailable(w)
		return
	}
	p := g.peers
	if !p.reserveSite(m.ID) {
		problem(w, 429, "网站连接繁忙，请稍后重试")
		return
	}
	defer p.releaseSite(m.ID)
	key := digest(r)
	websocket.Handler(func(conn *websocket.Conn) {
		conn.MaxPayloadBytes = peerBlock
		ch := siteChannel{conn}
		ctx, cancel := context.WithCancel(p.ctx)
		defer cancel()
		s := &peerSession{g: g, ctx: ctx, key: key, slots: make(chan struct{}, 1)}
		s.touch()
		// Hijacked connections outlive an HTTP server shutdown. Close on
		// logout, loss of workspace permission or gateway shutdown as well.
		stop := context.AfterFunc(ctx, func() { _ = ch.SetDeadline(time.Now()) })
		defer stop()
		if access == "workspace" {
			go s.watchWorkspace(ctx, cancel)
			s.workspace(ch)
		} else {
			s.resource(ch)
		}
	}).ServeHTTP(w, r)
}

func (s *peerSession) watchWorkspace(ctx context.Context, cancel context.CancelFunc) {
	tick := time.NewTicker(4 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if time.Since(time.Unix(s.last.Load(), 0)) > 3*time.Minute || !s.authorized(ctx, "workspace") {
				cancel()
				return
			}
		}
	}
}

// One fallback socket carries either the persistent workspace API or a single
// file. Bound these separately from ICE sessions to leave room to retry direct.
func (p *peerService) reserveSite(id int64) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.siteCount >= 96 || p.siteConnections[id] >= 16 {
		return false
	}
	p.siteCount++
	p.siteConnections[id]++
	return true
}
func (p *peerService) releaseSite(id int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.siteCount--
	p.siteConnections[id]--
	if p.siteConnections[id] == 0 {
		delete(p.siteConnections, id)
	}
}
