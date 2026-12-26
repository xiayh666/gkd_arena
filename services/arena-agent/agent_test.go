package main

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/net/websocket"
)

type fakeVehicle struct {
	agent    *agent
	logins   atomic.Int32
	sessions atomic.Int32
	attempts atomic.Int32
}

// The test server has no shell or CAN access. It recognizes a few literal
// commands, emits deterministic log rows, and echoes harmless test input.
func fixture(t *testing.T) *fakeVehicle {
	t.Helper()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() { cancel(); _ = listener.Close() })
	cfg := config{Listen: "127.0.0.1:17904", BehindTLS: true, Origins: []string{"http://127.0.0.1:15173", "https://arena.xiayh.com.cn"},
		Users: []string{"fixture"}, SSHPort: listener.Addr().(*net.TCPAddr).Port, HostPublicKey: "fixture.pub",
		Buses: []string{"can0", "can1", "can2"}, Shortcuts: []shortcut{{"uptime", "系统负载", "uptime"}}}
	mock := &fakeVehicle{agent: newAgent(ctx, cfg, signer.PublicKey())}
	server := &ssh.ServerConfig{PasswordCallback: func(c ssh.ConnMetadata, p []byte) (*ssh.Permissions, error) {
		mock.attempts.Add(1)
		if c.User() != "fixture" || string(p) != "x" {
			return nil, errors.New("no")
		}
		mock.logins.Add(1)
		return nil, nil
	}}
	server.AddHostKey(signer)
	go func() {
		for {
			raw, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer raw.Close()
				stop := context.AfterFunc(ctx, func() { _ = raw.Close() })
				defer stop()
				conn, channels, requests, err := ssh.NewServerConn(raw, server)
				if err != nil {
					return
				}
				defer conn.Close()
				mock.sessions.Add(1)
				defer mock.sessions.Add(-1)
				go ssh.DiscardRequests(requests)
				for incoming := range channels {
					if incoming.ChannelType() != "session" {
						_ = incoming.Reject(ssh.UnknownChannelType, "unknown")
						continue
					}
					ch, req, err := incoming.Accept()
					if err == nil {
						go fakeChannel(ch, req)
					}
				}
			}()
		}
	}()
	return mock
}

func fakeChannel(ch ssh.Channel, requests <-chan *ssh.Request) {
	defer ch.Close()
	done := func(status uint32) {
		_, _ = ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{status}))
	}
	for r := range requests {
		switch r.Type {
		case "pty-req", "window-change":
			_ = r.Reply(true, nil)
		case "shell":
			_ = r.Reply(true, nil)
			go ssh.DiscardRequests(requests)
			_, _ = io.WriteString(ch, "Arena NUC fixture ready\r\n")
			reader := bufio.NewScanner(ch)
			reader.Split(bufio.ScanBytes)
			line := ""
			for reader.Scan() {
				part := reader.Text()
				if part == "\r" || part == "\n" {
					if line == "exit" {
						done(0)
						return
					}
					_, _ = io.WriteString(ch, "echo "+line+"\r\n")
					line = ""
				} else {
					line += part
				}
			}
			return
		case "exec":
			var command struct{ Line string }
			if ssh.Unmarshal(r.Payload, &command) != nil {
				return
			}
			_ = r.Reply(true, nil)
			go ssh.DiscardRequests(requests)
			if command.Line == "uptime" {
				_, _ = io.WriteString(ch, "fixture output\n")
				done(0)
				return
			}
			_, buses, ok := strings.Cut(command.Line, "exec candump -L ")
			want, valid := captureCommand([]string{"can0", "can1", "can2"}, strings.Fields(buses))
			if !ok || !valid || command.Line != want {
				done(127)
				return
			}
			_, _ = io.WriteString(ch, "ARENA_CAN_V1\n")
			ticker := time.NewTicker(10 * time.Millisecond)
			defer ticker.Stop()
			for i := 0; i < 60000; i++ {
				<-ticker.C
				var data strings.Builder
				emit := func(bus, body string) {
					if slices.Contains(strings.Fields(buses), bus) {
						fmt.Fprintf(&data, "(%d.%06d) %s %s\n", 1700000000+i/100, i%100*10000, bus, body)
					}
				}
				for j := 1; j <= 8; j++ {
					pos := 32768 + int(1500*math.Sin(float64(i)/24+float64(j)*.25))
					vel := 2048 + int(120*math.Cos(float64(i)/24+float64(j)*.25))
					tau := 2048 + int(80*math.Sin(float64(i)/24))
					emit("can0", fmt.Sprintf("%03X#1%X%04X%03X%03X252A", 17+((j-1)%4)*2+(j-1)/4, j, pos, vel, tau))
				}
				for j := 1; j <= 4; j++ {
					emit("can1", fmt.Sprintf("20%d#%04X0014FFF22A00", j, i%8192))
				}
				emit("can0", "300#01020304")
				emit("can2", "12F#F7A23B46")
				if _, err := io.WriteString(ch, data.String()); err != nil {
					return
				}
			}
			done(0)
			return
		default:
			_ = r.Reply(false, nil)
		}
	}
}

// Opt-in local fixture used by the browser regression check. The test-only
// certificate and SSH key exist in memory and are discarded on shutdown.
func TestBrowserFixture(t *testing.T) {
	if os.Getenv("ARENA_TEST_BROWSER") != "1" {
		t.Skip("manual browser fixture")
	}
	fixture := fixture(t)
	server := httptest.NewUnstartedServer(fixture.agent)
	defer server.Close()
	server.StartTLS()
	fmt.Println("Agent fixture", server.URL)
	scanner := bufio.NewScanner(os.Stdin)
	_ = scanner.Scan()
}

func client(t *testing.T, f *fakeVehicle) *websocket.Conn {
	t.Helper()
	server := httptest.NewServer(f.agent)
	t.Cleanup(server.Close)
	c, err := websocket.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/v1/session", "", "http://127.0.0.1:15173")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	_ = c.SetDeadline(time.Now().Add(6 * time.Second))
	return c
}
func sendTest(t *testing.T, c *websocket.Conn, v any) {
	t.Helper()
	if err := websocket.JSON.Send(c, v); err != nil {
		t.Fatal(err)
	}
}
func next(t *testing.T, c *websocket.Conn, kind, state string) map[string]any {
	t.Helper()
	for i := 0; i < 64; i++ {
		var row map[string]any
		if err := websocket.JSON.Receive(c, &row); err != nil {
			t.Fatal(err)
		}
		if row["type"] == kind && (state == "" || row["state"] == state) {
			return row
		}
		if row["type"] != "frames" {
			t.Fatalf("unexpected event %v %v", row["type"], row["state"])
		}
	}
	t.Fatal("message missing")
	return nil
}
func TestToolsReuseAuthentication(t *testing.T) {
	f := fixture(t)
	c := client(t, f)
	sendTest(t, c, login{"login", "fixture", "x"})
	info := next(t, c, "ready", "")
	encoded, _ := json.Marshal(info)
	if strings.Contains(string(encoded), "command") {
		t.Fatal("shortcut command disclosed")
	}
	sendTest(t, c, operation{Type: "terminal.open", Cols: 90, Rows: 40})
	next(t, c, "terminal", "open")
	var text []byte
	if websocket.Message.Receive(c, &text) != nil || !strings.Contains(string(text), "fixture ready") {
		t.Fatal("terminal output")
	}
	if websocket.Message.Send(c, []byte("demo\r")) != nil || websocket.Message.Receive(c, &text) != nil || string(text) != "echo demo\r\n" {
		t.Fatal("terminal input")
	}
	sendTest(t, c, operation{Type: "can.start", Buses: []string{"can0"}})
	next(t, c, "can", "connected")
	p := next(t, c, "frames", "")
	if len(p["rows"].([]any)) == 0 {
		t.Fatal("empty data")
	}
	sendTest(t, c, operation{Type: "shortcut.run", ID: "uptime"})
	next(t, c, "shortcut", "running")
	if next(t, c, "output", "")["text"] != "fixture output\n" {
		t.Fatal("shortcut")
	}
	next(t, c, "shortcut", "finished")
	sendTest(t, c, operation{Type: "can.stop"})
	next(t, c, "can", "stopped")
	sendTest(t, c, operation{Type: "terminal.resize", Cols: 100, Rows: 25})
	sendTest(t, c, operation{Type: "terminal.close"})
	next(t, c, "terminal", "closed")
	sendTest(t, c, operation{Type: "ping"})
	next(t, c, "connection", "pong")
	if f.logins.Load() != 1 {
		t.Fatal("did not share a single login")
	}
	_ = c.Close()
	for i := 0; i < 100 && f.sessions.Load() != 0; i++ {
		time.Sleep(10 * time.Millisecond)
	}
	if f.sessions.Load() != 0 {
		t.Fatal("orphaned session")
	}
}
func TestOriginAndAuthRestrictions(t *testing.T) {
	f := fixture(t)
	for _, origin := range []string{"", "null", "https://invalid.example", "http://127.0.0.1:15173.example"} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodGet, "/v1/session", nil)
		r.Header.Set("Origin", origin)
		f.agent.ServeHTTP(w, r)
		if w.Code != 403 {
			t.Fatal("accepted an untrusted origin")
		}
	}
	c := client(t, f)
	sendTest(t, c, login{"login", "root", "x"})
	next(t, c, "connection", "denied")
	if f.attempts.Load() != 0 {
		t.Fatal("unlisted user reached SSH")
	}
	c = client(t, f)
	sendTest(t, c, map[string]string{"type": "login", "user": "fixture", "password": "x", "host": "ignored"})
	next(t, c, "connection", "invalid")
	if f.attempts.Load() != 0 {
		t.Fatal("remote destination override accepted")
	}
	c = client(t, f)
	sendTest(t, c, login{"login", "fixture", "wrong"})
	next(t, c, "connection", "denied")
	if f.logins.Load() != 0 {
		t.Fatal("wrong login accepted")
	}
}
func TestBindingsAndActions(t *testing.T) {
	f := fixture(t)
	if err := f.agent.cfg.validate(); err != nil {
		t.Fatal(err)
	}
	c := client(t, f)
	sendTest(t, c, login{"login", "fixture", "x"})
	next(t, c, "ready", "")
	sendTest(t, c, operation{Type: "shortcut.run", ID: "unknown"})
	next(t, c, "shortcut", "invalid")
	sendTest(t, c, operation{Type: "can.start", Buses: []string{"can8"}})
	next(t, c, "can", "invalid")
	for _, buses := range [][]string{nil, {"can0", "can0"}, {"can0;extra"}, {"can0 -e"}, {"any"}, {"can0\n"}} {
		if _, ok := captureCommand([]string{"can0", "can1"}, buses); ok {
			t.Fatal("bad interface accepted")
		}
	}
	if _, ok := captureCommand([]string{"can0", "can1"}, []string{"can1", "can0"}); !ok {
		t.Fatal("real interfaces rejected")
	}
	for _, origin := range []string{"https://*", "https://a/login", "http://example.com", "https://u@example.org", "https://a:443?text", "http://localhost.invalid"} {
		if validOrigin(origin) {
			t.Fatal("bad browser origin accepted")
		}
	}
	cfg := f.agent.cfg
	cfg.Listen = "0.0.0.0:17904"
	if cfg.validate() == nil {
		t.Fatal("plaintext on LAN permitted")
	}
}
