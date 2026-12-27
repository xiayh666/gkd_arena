//go:build linux && integration

package main

import (
	"arena-agent/internal/release"
	"bytes"
	"context"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/net/websocket"
)

// Exercise just the release tools, private directory, loopback Agent and
// local unpacking. All input files, keys, users and the SSH service are fixtures.
func TestVehicleProgramLifecycle(t *testing.T) {
	if testing.Short() || os.Geteuid() == 0 || (runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64") {
		t.Skip("requires unprivileged Linux release runner")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	command := func(name string, args ...string) string {
		t.Helper()
		cmd := exec.CommandContext(ctx, name, args...)
		cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		output, err := cmd.Output()
		if err != nil {
			t.Fatalf("%s: %v %s", filepath.Base(name), err, stderr.String())
		}
		return strings.TrimSpace(string(output))
	}
	write := func(file string, data []byte) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	dir, pairs, staged, image := t.TempDir(), t.TempDir(), t.TempDir(), t.TempDir()
	key := filepath.Join(dir, "disposable")
	tool := filepath.Join(dir, "release")
	command("go", "build", "-mod=readonly", "-buildvcs=false", "-trimpath", "-o", tool, "./cmd/release")
	command(tool, "init", key)
	public := command(tool, "public", key)
	input := filepath.Join(pairs, "example.tar.gz")
	archive := testArchive(t, "fixture/contents", "this is only data")
	write(input, archive)
	command(tool, "program-sign", key, "example", "any", "1.0.0", input, filepath.Join(pairs, "example.json"))
	command("python3", "../../deploy/site/stage-programs.py", pairs, "--destination", staged)
	raw, err := os.ReadFile(filepath.Join(staged, "index.json"))
	var index struct {
		Schema   int              `json:"schema"`
		Releases []programRelease `json:"releases"`
	}
	if err != nil || !parse(raw, &index) || index.Schema != 1 || len(index.Releases) != 1 {
		t.Fatal("invalid staged program index")
	}
	p := index.Releases[0]
	data, err := os.ReadFile(filepath.Join(staged, p.ID+"-"+p.Arch+"-"+p.SHA256+".tar.gz"))
	if err != nil || !bytes.Equal(data, archive) {
		t.Fatal("staging changed the signed archive")
	}

	f := fixture(t)
	cfg := f.agent.cfg
	cfg.ProgramUsers = []string{"fixture"}
	cfg.ProgramPublicKey = public
	cfg.Buses = nil
	cfg.Shortcuts = nil
	state := filepath.Join(image, "var/lib/arena-agent")
	if err := os.MkdirAll(filepath.Dir(state), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(state, 0700); err != nil {
		t.Fatal(err)
	}
	cfg.HostPublicKey = filepath.Join(image, "etc/arena-agent/fixture.pub")
	write(cfg.HostPublicKey, ssh.MarshalAuthorizedKey(f.agent.key))
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cfg.Listen = listener.Addr().String()
	listener.Close()
	configPath := filepath.Join(image, "etc/arena-agent/config.json")
	saveConfig := func() {
		t.Helper()
		raw, err := json.Marshal(cfg)
		if err != nil {
			t.Fatal(err)
		}
		write(configPath, raw)
	}
	saveConfig()
	agentBin := filepath.Join(image, "usr/local/bin/arena-agent")
	command("go", "build", "-mod=readonly", "-buildvcs=false", "-trimpath", "-o", agentBin, ".")
	command(agentBin, "--config", configPath, "--check-config")
	command(agentBin, "--config", configPath, "--check")
	for _, args := range [][]string{{"--prepare-program="}, {"--for-user="}, {"--unpack-program=false"}, {"--prepare-program", "example@1.0.0", "--for-user", "operator", "--config", configPath}} {
		cmd := exec.CommandContext(ctx, agentBin, args...)
		if cmd.Run() == nil {
			t.Fatal("invalid preparation flags accepted")
		}
	}

	visit := func(transfer bool) {
		t.Helper()
		cmd := exec.CommandContext(ctx, agentBin, "--config", configPath)
		cmd.Env = []string{"STATE_DIRECTORY=" + state}
		cmd.Stderr = os.Stderr
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		defer func() {
			_ = cmd.Process.Signal(os.Interrupt)
			if err := cmd.Wait(); err != nil {
				t.Error("Agent stopped unexpectedly", err)
			}
		}()
		var c *websocket.Conn
		for range 200 {
			c, err = websocket.Dial("ws://"+cfg.Listen+"/v1/session", "", cfg.Origins[0])
			if err == nil {
				break
			}
			time.Sleep(25 * time.Millisecond)
		}
		if err != nil {
			t.Fatal("loopback Agent not ready")
		}
		defer c.Close()
		_ = c.SetDeadline(time.Now().Add(10 * time.Second))
		sendTest(t, c, login{"login", "fixture", "x"})
		ready := next(t, c, "ready", "")
		if ready["programs"] != true || ready["programSigner"] != release.Fingerprint(cfg.programKey()) ||
			ready["agent"].(map[string]any)["managed"] != false {
			t.Fatal("unexpected program or Agent update capability")
		}
		if transfer {
			uploadProgram(t, c, p, data, "installed")
			if items := listPrograms(t, c); len(items) != 1 || items[0].Active {
				t.Fatal("implicit selection")
			}
			sendTest(t, c, programRequest{Type: "program.activate", ID: p.ID, Version: p.Version})
			next(t, c, "program", "activated")
		}
		if items := listPrograms(t, c); len(items) != 1 || items[0].programRelease != p || !items[0].Active {
			t.Fatal("selected release not retained")
		}
	}
	visit(true)
	visit(false)

	// Admin-only preparation runs in a throwaway, networkless scratch image.
	// No host directories, real accounts or credentials are mounted in it.
	cfg.HostPublicKey = "/etc/arena-agent/fixture.pub"
	saveConfig()
	write(filepath.Join(image, "etc/passwd"), []byte("root:x:0:0:root:/:/none\nfixture:x:2001:2001::/:/none\noperator:x:2002:2002::/:/none\n"))
	write(filepath.Join(image, "etc/group"), []byte("root:x:0:\nfixture:x:2001:\noperator:x:2002:\n"))
	write(filepath.Join(image, "Dockerfile"), []byte("FROM scratch\nCOPY etc /etc\nCOPY var /var\nCOPY usr /usr\nENTRYPOINT [\"/usr/local/bin/arena-agent\"]\n"))
	imageID := command("docker", "build", "--network=none", "--quiet", image)
	defer exec.Command("docker", "image", "rm", imageID).Run()
	prepare := func(target, user string) (string, error) {
		t.Helper()
		output, err := exec.CommandContext(ctx, "docker", "run", "--rm", "--network=none", "--read-only",
			"--tmpfs", "/var/lib/arena-prepared:mode=0711,noexec,nosuid,nodev", "--cap-drop=ALL", "--cap-add=CHOWN",
			"--cap-add=SETUID", "--cap-add=SETGID", "--security-opt=no-new-privileges",
			imageID, "--prepare-program", target, "--for-user", user).CombinedOutput()
		return strings.TrimSpace(string(output)), err
	}
	for _, test := range [][2]string{{"example@1.0.0", "root"}, {"example@1.0.0", "fixture"}, {"example@2.0.0", "operator"}} {
		if _, err := prepare(test[0], test[1]); err == nil {
			t.Fatal("invalid local preparation accepted")
		}
	}
	if dir, err := prepare("example@1.0.0", "operator"); err != nil || filepath.Dir(dir) != preparedRoot || !strings.HasPrefix(filepath.Base(dir), "example-1.0.0-") {
		t.Fatalf("local preparation: %v %s", err, dir)
	}
}
