//go:build linux && integration

package main

import (
	"arena-agent/internal/release"
	"encoding/hex"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/net/websocket"
)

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
