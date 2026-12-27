package main

import (
	"arena-agent/internal/release"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"golang.org/x/net/websocket"
)

// Populated by build.sh. Plain source builds can be used for debugging but
// cannot receive updates until the installer pins a release verification key.
var trustedKey string

func verificationKey() ed25519.PublicKey {
	k, err := hex.DecodeString(trustedKey)
	if err != nil || len(k) != ed25519.PublicKeySize {
		return nil
	}
	return ed25519.PublicKey(k)
}

type updater struct {
	dir, slot string
	key       ed25519.PublicKey
	restart   func()
}

func (u *updater) info() map[string]any {
	info := map[string]any{"version": release.Version, "arch": runtime.GOARCH, "managed": u != nil}
	if u != nil {
		info["signer"] = release.Fingerprint(u.key)
	}
	return info
}

func nextSlot(current string) string {
	if current == "a" {
		return "b"
	}
	return "a"
}
func (u *updater) binary(slot string) string { return filepath.Join(u.dir, "agent-"+slot) }
func syncDirectory(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
func replace(path string, data []byte) error {
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, ".meta-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if _, err = f.Write(data); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	if err = os.Rename(f.Name(), path); err != nil {
		return err
	}
	return syncDirectory(dir)
}

// Validate again on every launch, including after a power loss. Only the
// supervisor changes the active slot, after the replacement has bound its port.
func (u *updater) verifySlot(slot string) (release.Manifest, error) {
	var m release.Manifest
	if slot != "a" && slot != "b" {
		return m, errors.New("unknown slot")
	}
	path := u.binary(slot)
	meta, err := readRegularNoFollow(path+".json", 2048)
	if err != nil || len(meta) > 2048 || !parse(meta, &m) || !m.Verify(u.key, runtime.GOARCH) ||
		!release.Newer(m.Version, release.Version) {
		return m, errors.New("bad release manifest")
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return m, errors.New("invalid executable")
	}
	info, statErr := f.Stat()
	if statErr != nil || !info.Mode().IsRegular() || info.Size() != m.Size || info.Mode().Perm() != 0700 {
		_ = f.Close()
		return m, errors.New("invalid executable")
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(f, m.Size+1))
	if err != nil || n != m.Size || hex.EncodeToString(h.Sum(nil)) != m.SHA256 {
		return m, errors.New("invalid digest")
	}
	return m, nil
}

func readRegularNoFollow(path string, max int64) ([]byte, error) {
	// A FIFO must fail the regular-file check without waiting for a writer.
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() < 0 || info.Size() > max {
		return nil, errors.New("invalid sidecar")
	}
	data, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil || int64(len(data)) > max {
		return nil, errors.New("invalid sidecar")
	}
	return data, nil
}

// This is an exclusive, SSH-authenticated channel. Binary data is never
// interpreted as keystrokes and no command, path, URL or key comes from the UI.
func (a *agent) update(s *session, m *release.Manifest) {
	report := func(state string) { s.event("update", state) }
	u := a.updates
	if u == nil {
		report("disabled")
		return
	}
	if m == nil || !m.Verify(u.key, runtime.GOARCH) {
		report("untrusted")
		return
	}
	if !release.Newer(m.Version, release.Version) {
		report("not_newer")
		return
	}
	s.mu.Lock()
	busy := s.command != nil || s.monitor != nil || s.shell != nil
	s.mu.Unlock()
	a.mu.Lock()
	if busy || a.updating || a.programBusy || len(a.slots) != 1 {
		a.mu.Unlock()
		report("busy")
		return
	}
	a.updating = true
	a.mu.Unlock()
	committed := false
	defer func() {
		if !committed {
			a.mu.Lock()
			a.updating = false
			a.mu.Unlock()
		}
	}()
	f, err := os.CreateTemp(u.dir, ".transfer-")
	if err != nil {
		report("storage")
		return
	}
	defer os.Remove(f.Name())
	defer f.Close()
	h := sha256.New()
	writer := io.MultiWriter(f, h)
	var received, ack int64
	var msg wire
	end := time.Now().Add(3 * time.Minute)
	report("receiving")
	for {
		until := time.Now().Add(15 * time.Second)
		if end.Before(until) {
			until = end
		}
		_ = s.ws.SetReadDeadline(until)
		if input.Receive(s.ws, &msg) != nil || s.ctx.Err() != nil {
			return
		}
		if msg.kind == websocket.TextFrame {
			var cmd struct {
				Type string `json:"type"`
			}
			if len(msg.data) > 128 || !parse(msg.data, &cmd) {
				report("invalid")
				return
			}
			if cmd.Type == "ping" {
				s.event("connection", "pong")
				continue
			}
			if cmd.Type != "update.commit" || received != m.Size {
				report("invalid")
				return
			}
			break
		}
		count := int64(len(msg.data))
		if count == 0 || received+count > m.Size {
			report("invalid")
			return
		}
		if _, err := writer.Write(msg.data); err != nil {
			report("storage")
			return
		}
		received += count
		if received-ack >= 256<<10 || received == m.Size {
			if s.send(map[string]any{"type": "update", "state": "progress", "bytes": received}) != nil {
				return
			}
			ack = received
		}
	}
	if hex.EncodeToString(h.Sum(nil)) != m.SHA256 {
		report("mismatch")
		return
	}
	path := u.binary(nextSlot(u.slot))
	meta, err := json.Marshal(m)
	if err != nil || f.Chmod(0700) != nil || f.Sync() != nil || f.Close() != nil || os.Rename(f.Name(), path) != nil || replace(path+".json", meta) != nil {
		report("storage")
		return
	}
	committed = true
	report("restarting")
	u.restart()
}
