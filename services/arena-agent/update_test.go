package main

import (
	"arena-agent/internal/release"
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/net/websocket"
)

func managedFixture(t *testing.T) (*fakeVehicle, ed25519.PrivateKey, *atomic.Bool) {
	t.Helper()
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	vehicle := fixture(t)
	restarted := &atomic.Bool{}
	vehicle.agent.updates = &updater{dir: t.TempDir(), slot: baseSlot, key: public, restart: func() { restarted.Store(true) }}
	return vehicle, private, restarted
}

func readyAgent(t *testing.T, c *websocket.Conn) map[string]any {
	t.Helper()
	sendTest(t, c, login{"login", "fixture", "x"})
	return next(t, c, "ready", "")["agent"].(map[string]any)
}

func uploadAgent(t *testing.T, c *websocket.Conn, m release.Manifest, data []byte, result string) {
	t.Helper()
	sendTest(t, c, operation{Type: "update.begin", Release: &m})
	next(t, c, "update", "receiving")
	for sent := 0; sent < len(data); {
		end := min(sent+(16<<10), len(data))
		if err := websocket.Message.Send(c, data[sent:end]); err != nil {
			t.Fatal(err)
		}
		sent = end
		if sent%(256<<10) == 0 || sent == len(data) {
			progress := next(t, c, "update", "progress")
			if progress["bytes"] != float64(sent) {
				t.Fatal("wrong upload offset")
			}
		}
	}
	sendTest(t, c, operation{Type: "update.commit"})
	next(t, c, "update", result)
}

func TestUpdateRequiresNewSignedReleaseAndExclusiveSession(t *testing.T) {
	for _, reason := range []string{"arch", "other_key", "altered", "same", "older", "busy", "disabled", "short", "interrupted", "mismatch"} {
		t.Run(reason, func(t *testing.T) {
			vehicle, private, restarted := managedFixture(t)
			u := vehicle.agent.updates
			if reason == "disabled" {
				vehicle.agent.updates = nil
			}
			c := client(t, vehicle)
			info := readyAgent(t, c)
			if info["managed"] != (reason != "disabled") || info["version"] != release.Version {
				t.Fatal("invalid readiness metadata")
			}
			binary := []byte("fixture")
			m := release.Sign(private, runtime.GOARCH, "9.0.0", binary)
			rejection := "untrusted"
			switch reason {
			case "arch":
				arch := "arm64"
				if runtime.GOARCH == arch {
					arch = "amd64"
				}
				m = release.Sign(private, arch, m.Version, binary)
			case "other_key":
				_, other, err := ed25519.GenerateKey(rand.Reader)
				if err != nil {
					t.Fatal(err)
				}
				m = release.Sign(other, runtime.GOARCH, m.Version, binary)
			case "altered":
				m.Size++
			case "same":
				m = release.Sign(private, m.Arch, release.Version, binary)
				rejection = "not_newer"
			case "older":
				m = release.Sign(private, m.Arch, "0.0.1", binary)
				rejection = "not_newer"
			case "disabled":
				rejection = "disabled"
			case "busy":
				readyAgent(t, client(t, vehicle))
				rejection = "busy"
			case "mismatch":
				binary[0]++
			}
			if reason == "mismatch" {
				uploadAgent(t, c, m, binary, "mismatch")
			} else {
				sendTest(t, c, operation{Type: "update.begin", Release: &m})
				if reason == "short" || reason == "interrupted" {
					next(t, c, "update", "receiving")
					if err := websocket.Message.Send(c, binary[:2]); err != nil {
						t.Fatal(err)
					}
					if reason == "short" {
						sendTest(t, c, operation{Type: "update.commit"})
						next(t, c, "update", "invalid")
					}
				} else {
					next(t, c, "update", rejection)
				}
			}
			_ = c.Close()
			for i := 0; i < 150; i++ {
				vehicle.agent.mu.Lock()
				idle := !vehicle.agent.updating
				vehicle.agent.mu.Unlock()
				if idle {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
			if files, err := os.ReadDir(u.dir); err != nil || len(files) != 0 || restarted.Load() {
				t.Fatal("an aborted upload left an executable, temporary file or restart request")
			}
		})
	}
}

func TestUpdateStagesOnlyVerifiedBytes(t *testing.T) {
	vehicle, private, restarted := managedFixture(t)
	c := client(t, vehicle)
	readyAgent(t, c)
	data := bytes.Repeat([]byte("test"), 150000)
	m := release.Sign(private, runtime.GOARCH, "2.10.0", data)
	uploadAgent(t, c, m, data, "restarting")
	for i := 0; i < 100 && !restarted.Load(); i++ {
		time.Sleep(5 * time.Millisecond)
	}
	u := vehicle.agent.updates
	if stored, err := u.verifySlot("a"); err != nil || stored != m || !restarted.Load() {
		t.Fatal("verified upload was not staged")
	}
	if _, err := os.Stat(filepath.Join(u.dir, "current")); !os.IsNotExist(err) {
		t.Fatal("worker switched the active slot before supervisor confirmation")
	}
	data[0]++
	if err := os.WriteFile(u.binary("a"), data, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := u.verifySlot("a"); err == nil {
		t.Fatal("accepted damaged executable")
	}
}

// Run the real Linux supervisor, worker and updater as an ordinary test user.
// SSH is provided by the loopback-only fake with no terminal or device access.
func TestManagedAgentLifecycle(t *testing.T) {
	if testing.Short() || os.Geteuid() == 0 || (runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64") {
		t.Skip("requires unprivileged Linux release runner")
	}
	vehicle, private, _ := managedFixture(t)
	cfg := vehicle.agent.cfg
	dir, state := t.TempDir(), t.TempDir()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cfg.Listen = listener.Addr().String()
	_ = listener.Close()
	cfg.HostPublicKey = filepath.Join(dir, "fixture.pub")
	if err := os.WriteFile(cfg.HostPublicKey, ssh.MarshalAuthorizedKey(vehicle.agent.key), 0600); err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(dir, "config.json")
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(configPath, raw, 0600); err != nil {
		t.Fatal(err)
	}
	build := func(version string) string {
		t.Helper()
		dest := filepath.Join(dir, "agent-"+version)
		flags := "-s -w -X main.trustedKey=" + hex.EncodeToString(vehicle.agent.updates.key) + " -X arena-agent/internal/release.Version=" + version
		cmd := exec.Command("go", "build", "-mod=readonly", "-buildvcs=false", "-trimpath", "-ldflags", flags, "-o", dest, ".")
		cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("build: %v %s", err, out)
		}
		return dest
	}
	base := build("1.1.0")
	update, err := os.ReadFile(build("1.1.1"))
	if err != nil {
		t.Fatal(err)
	}
	start := func() func() {
		t.Helper()
		service := exec.Command(base, "--config", configPath)
		service.Env = append(os.Environ(), "STATE_DIRECTORY="+state)
		service.Stderr = os.Stderr
		if err := service.Start(); err != nil {
			t.Fatal(err)
		}
		stop := func() {
			if service.ProcessState != nil {
				return
			}
			_ = service.Process.Signal(os.Interrupt)
			done := make(chan error, 1)
			go func() { done <- service.Wait() }()
			select {
			case <-done:
			case <-time.After(4 * time.Second):
				_ = service.Process.Kill()
				<-done
				t.Fatal("supervisor failed to stop")
			}
		}
		t.Cleanup(stop)
		return stop
	}
	connect := func(version string) *websocket.Conn {
		t.Helper()
		for i := 0; i < 200; i++ {
			c, err := websocket.Dial("ws://"+cfg.Listen+"/v1/session", "", cfg.Origins[0])
			if err != nil {
				time.Sleep(40 * time.Millisecond)
				continue
			}
			t.Cleanup(func() { _ = c.Close() })
			_ = c.SetDeadline(time.Now().Add(12 * time.Second))
			info := readyAgent(t, c)
			if info["version"] != version || info["managed"] != true || info["signer"] != release.Fingerprint(vehicle.agent.updates.key) {
				t.Fatal("unexpected version after restart", info["version"])
			}
			return c
		}
		t.Fatal("worker failed to start")
		return nil
	}
	stop := start()
	c := connect("1.1.0")
	time.Sleep(1500 * time.Millisecond)
	uploadAgent(t, c, release.Sign(private, runtime.GOARCH, "1.1.1", update), update, "restarting")
	_ = c.Close()
	c = connect("1.1.1")
	for i := 0; i < 200; i++ {
		if current, err := os.ReadFile(filepath.Join(state, "current")); err == nil && string(current) == "a" {
			break
		}
		if i == 199 {
			t.Fatal("supervisor did not persist the confirmed slot")
		}
		time.Sleep(20 * time.Millisecond)
	}
	// A correctly authenticated candidate that cannot start must not replace
	// the working slot. This test payload is deliberately not an executable.
	unstartable := []byte("invalid executable format")
	uploadAgent(t, c, release.Sign(private, runtime.GOARCH, "1.1.2", unstartable), unstartable, "restarting")
	_ = c.Close()
	time.Sleep(200 * time.Millisecond)
	c = connect("1.1.1")
	_ = c.Close()
	stop()
	start()
	c = connect("1.1.1")
	_ = c.Close()
}
