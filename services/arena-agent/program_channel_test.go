package main

import (
	"arena-agent/internal/release"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"golang.org/x/net/websocket"
)

func enableProgramFixture(t *testing.T, f *fakeVehicle, key ed25519.PublicKey) {
	t.Helper()
	f.agent.cfg.ProgramUsers = []string{"fixture"}
	f.agent.cfg.ProgramPublicKey = hex.EncodeToString(key)
	if err := f.agent.cfg.validate(); err != nil {
		t.Fatal(err)
	}
	f.agent.programs = &programStore{dir: filepath.Join(t.TempDir(), "programs"), key: f.agent.cfg.programKey()}
}

func loginPrograms(t *testing.T, f *fakeVehicle) *websocket.Conn {
	t.Helper()
	c := client(t, f)
	sendTest(t, c, login{"login", "fixture", "x"})
	info := next(t, c, "ready", "")
	if info["programs"] != true || info["programSigner"] != release.Fingerprint(f.agent.programs.key) ||
		info["agent"].(map[string]any)["arch"] != runtime.GOARCH {
		t.Fatal("program capabilities missing")
	}
	return c
}

func listPrograms(t *testing.T, c *websocket.Conn) []installedProgram {
	t.Helper()
	sendTest(t, c, programRequest{Type: "program.list"})
	data, err := json.Marshal(next(t, c, "program", "listed")["items"])
	var items []installedProgram
	if err != nil || !parse(data, &items) || items == nil {
		t.Fatal("expected a list of installed versions")
	}
	return items
}

func uploadProgram(t *testing.T, c *websocket.Conn, p programRelease, data []byte, result string) {
	t.Helper()
	sendTest(t, c, programRequest{Type: "program.install", Release: &p})
	next(t, c, "program", "receiving")
	for sent := 0; sent < len(data); {
		end := min(sent+(16<<10), len(data))
		if err := websocket.Message.Send(c, data[sent:end]); err != nil {
			t.Fatal(err)
		}
		sent = end
		if sent%programBatch == 0 || sent == len(data) {
			if next(t, c, "program", "progress")["bytes"] != float64(sent) {
				t.Fatal("incorrect cumulative acknowledgement")
			}
		}
		if sent == 16<<10 {
			sendTest(t, c, programRequest{Type: "ping"})
			next(t, c, "connection", "pong")
		}
	}
	sendTest(t, c, programRequest{Type: "program.commit", ID: p.ID, Version: p.Version})
	next(t, c, "program", result)
}

func waitProgramClosed(t *testing.T, a *agent) {
	t.Helper()
	for range 200 {
		a.mu.Lock()
		idle := !a.programBusy && len(a.slots) == 0
		a.mu.Unlock()
		if idle {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("program session did not close")
}

func TestProgramChannelAuthorization(t *testing.T) {
	for _, mode := range []string{"disabled", "other-user", "unconfigured-store"} {
		t.Run(mode, func(t *testing.T) {
			f := fixture(t)
			if mode != "disabled" {
				enableProgramFixture(t, f, testKey(t).Public().(ed25519.PublicKey))
				if mode == "other-user" {
					f.agent.cfg.Users = append(f.agent.cfg.Users, "other")
					f.agent.cfg.ProgramUsers = []string{"other"}
				} else {
					f.agent.programs = nil
				}
			}
			c := client(t, f)
			sendTest(t, c, login{"login", "fixture", "x"})
			ready := next(t, c, "ready", "")
			if ready["programs"] != nil || ready["programSigner"] != nil {
				t.Fatal("program access disclosed without a grant")
			}
			sendTest(t, c, programRequest{Type: "program.list"})
			next(t, c, "program", "disabled")
		})
	}
	cfg := fixture(t).agent.cfg
	for _, users := range [][]string{{"root"}, {"someone"}, {"fixture", "fixture"}} {
		cfg.ProgramUsers = users
		cfg.ProgramPublicKey = strings.Repeat("a", 64)
		if cfg.validate() == nil {
			t.Fatal("accepted invalid program grant")
		}
	}
	cfg.ProgramUsers = []string{"fixture"}
	for _, key := range []string{"", strings.Repeat("A", 64), strings.Repeat("g", 64), strings.Repeat("0", 64), strings.Repeat("1", 63)} {
		cfg.ProgramPublicKey = key
		if cfg.validate() == nil {
			t.Fatal("accepted invalid public key")
		}
	}
}

func TestProgramChannelCommitSelectAndRestore(t *testing.T) {
	f, _, restarted := managedFixture(t)
	key := testKey(t)
	enableProgramFixture(t, f, key.Public().(ed25519.PublicKey))
	c := loginPrograms(t, f)
	sendTest(t, c, programRequest{Type: "ping"})
	next(t, c, "connection", "pong")
	if len(listPrograms(t, c)) != 0 {
		t.Fatal("nonempty initial inventory")
	}
	sendTest(t, c, programRequest{Type: "ping"})
	next(t, c, "connection", "pong")

	noise := make([]byte, programBatch+1024)
	if _, err := rand.Read(noise); err != nil {
		t.Fatal(err)
	}
	data := testArchive(t, "fixture/content", string(noise))
	if len(data) <= programBatch {
		t.Fatal("fixture does not cross an acknowledgement boundary")
	}
	first := programSecurityRelease(key, "1.0.0", data)
	uploadProgram(t, c, first, data, "installed")
	if items := listPrograms(t, c); len(items) != 1 || items[0].Active || items[0].Previous || items[0].programRelease != first {
		t.Fatal("installation changed selection or metadata")
	}
	selectVersion := func(p programRelease, action, result string) {
		t.Helper()
		sendTest(t, c, programRequest{Type: "program." + action, ID: p.ID, Version: p.Version})
		next(t, c, "program", result)
	}
	selectVersion(first, "activate", "activated")
	other := testArchive(t, "fixture/content", "new version")
	second := programSecurityRelease(key, "1.1.0", other)
	uploadProgram(t, c, second, other, "installed")
	if items := listPrograms(t, c); len(items) != 2 || !items[0].Active || items[1].Active || items[1].Previous {
		t.Fatal("installation replaced the selected version")
	}
	selectVersion(second, "activate", "activated")
	if items := listPrograms(t, c); !items[0].Previous || !items[1].Active {
		t.Fatal("wrong version history")
	}
	selectVersion(first, "rollback", "rolled_back")
	uploadProgram(t, c, second, other, "rejected")
	_ = c.Close()
	waitProgramClosed(t, f.agent)
	store := &programStore{dir: f.agent.programs.dir, key: f.agent.cfg.programKey()}
	if err := store.cleanStaging(); err != nil {
		t.Fatal(err)
	}
	items, err := store.list()
	if err != nil || len(items) != 2 || !items[0].Active || !items[1].Previous || restarted.Load() {
		t.Fatal("restart lost program state or updated the Agent")
	}
}

func TestProgramChannelIsolation(t *testing.T) {
	for _, op := range []string{"terminal.open", "can.start", "shortcut.run", "bench", "update.begin", "program.commit"} {
		t.Run(op, func(t *testing.T) {
			f := fixture(t)
			enableProgramFixture(t, f, testKey(t).Public().(ed25519.PublicKey))
			c := loginPrograms(t, f)
			listPrograms(t, c)
			// An exclusive admission rejects another connection before login.
			req := httptest.NewRequest(http.MethodGet, "/v1/session", nil)
			req.Header.Set("Origin", f.agent.cfg.Origins[0])
			req.Header.Set("Upgrade", "websocket")
			req.Header.Set("Sec-WebSocket-Version", "13")
			req.Header.Set("Sec-WebSocket-Key", "fixture")
			w := httptest.NewRecorder()
			f.agent.ServeHTTP(w, req)
			if w.Code != http.StatusServiceUnavailable || f.attempts.Load() != 1 {
				t.Fatal("concurrent connection accepted")
			}
			sendTest(t, c, operation{Type: op})
			next(t, c, "program", "invalid")
		})
	}
	f := fixture(t)
	enableProgramFixture(t, f, testKey(t).Public().(ed25519.PublicKey))
	tools := loginPrograms(t, f)
	sendTest(t, tools, operation{Type: "terminal.resize", Cols: 80, Rows: 24})
	second := loginPrograms(t, f)
	sendTest(t, second, programRequest{Type: "program.list"})
	next(t, second, "program", "busy")
	sendTest(t, tools, programRequest{Type: "program.list"})
	next(t, tools, "connection", "invalid")
}

func TestProgramChannelRefusalsAndCancellation(t *testing.T) {
	for _, reason := range []string{"untrusted", "mismatch", "short", "wrong-version", "excess", "cross-channel", "canceled"} {
		t.Run(reason, func(t *testing.T) {
			f := fixture(t)
			key := testKey(t)
			enableProgramFixture(t, f, key.Public().(ed25519.PublicKey))
			c := loginPrograms(t, f)
			data := testArchive(t, "fixture/file", "test")
			p := testProgramRelease(t, key, data)
			if reason == "untrusted" {
				p = testProgramRelease(t, testKey(t), data)
			}
			sendTest(t, c, programRequest{Type: "program.install", Release: &p})
			if reason == "untrusted" {
				next(t, c, "program", "untrusted")
			} else {
				next(t, c, "program", "receiving")
				switch reason {
				case "canceled", "short":
					data = data[:1]
				case "excess":
					data = append(data, 0)
				case "mismatch":
					data[0] ^= 1
				}
				if err := websocket.Message.Send(c, data); err != nil {
					t.Fatal(err)
				}
				if int64(len(data)) == p.Size {
					next(t, c, "program", "progress")
				}
				if reason != "canceled" {
					if reason != "excess" {
						commit := programRequest{Type: "program.commit", ID: p.ID, Version: p.Version}
						if reason == "wrong-version" {
							commit.Version = "9.9.9"
						}
						if reason == "cross-channel" {
							commit = programRequest{Type: "terminal.open"}
						}
						sendTest(t, c, commit)
					}
					status := "invalid"
					if reason == "mismatch" {
						status = "mismatch"
					}
					next(t, c, "program", status)
				}
			}
			_ = c.Close()
			waitProgramClosed(t, f.agent)
			store := f.agent.programs
			if items, err := store.list(); err != nil || len(items) != 0 {
				t.Fatal("incomplete program installed")
			}
			if files, err := os.ReadDir(store.dir); err == nil {
				for _, entry := range files {
					if strings.HasPrefix(entry.Name(), ".upload-") {
						t.Fatal("stale upload")
					}
				}
			} else if !os.IsNotExist(err) {
				t.Fatal(err)
			}
			retry := loginPrograms(t, f)
			if len(listPrograms(t, retry)) != 0 {
				t.Fatal("replayed a failed operation")
			}
		})
	}
}

func TestProgramRequestRejectsAmbiguousFrames(t *testing.T) {
	for _, text := range []string{
		"{\"type\":\"program.list\",\"type\":\"program.list\"}",
		"{\"Type\":\"program.list\"}",
		"{\"type\":\"program.list\",\"id\":\"heavy\"}",
		"{\"type\":\"program.install\",\"release\":null}",
		"{\"type\":\"program.activate\",\"id\":\"../heavy\",\"version\":\"1.0.0\"}",
		"{\"type\":\"program.list\"}\n{}",
	} {
		if _, ok := readProgramRequest(wire{kind: websocket.TextFrame, data: []byte(text)}); ok {
			t.Fatal("accepted invalid program request")
		}
	}
	if _, ok := readProgramRequest(wire{kind: websocket.BinaryFrame, data: []byte("{\"type\":\"program.list\"}")}); ok {
		t.Fatal("binary interpreted as JSON")
	}
}
