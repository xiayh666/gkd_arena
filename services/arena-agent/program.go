package main

import (
	"arena-agent/internal/release"
	"crypto/ed25519"
	"errors"
	"os"
	"runtime"
	"time"

	"golang.org/x/net/websocket"
)

const (
	maxProgramArchive = release.MaxProgramSize
	programBatch      = 256 << 10
)

var (
	programID      = release.ProgramID
	programVersion = release.ProgramVersion
)

type programRelease release.Program

func (p programRelease) verify(key ed25519.PublicKey) bool {
	return release.Program(p).Verify(key, runtime.GOARCH)
}

type programRequest struct {
	Type    string          `json:"type"`
	ID      string          `json:"id,omitempty"`
	Version string          `json:"version,omitempty"`
	Release *programRelease `json:"release,omitempty"`
}

// Reject ambiguous requests before choosing a channel. The commit must
// repeat the identity of this connection's one in-flight installation.
func readProgramRequest(msg wire) (programRequest, bool) {
	if msg.kind != websocket.TextFrame || len(msg.data) > 2048 {
		return programRequest{}, false
	}
	fields := wireFields(msg.data, "type", "id", "version", "release")
	req := programRequest{Type: fields.text("type")}
	switch req.Type {
	case "ping", "program.list":
		return req, len(fields) == 1
	case "program.install":
		meta := wireFields(fields["release"], "id", "arch", "version", "size", "sha256", "signer", "signature")
		if len(fields) != 2 || len(meta) != 7 || !fields.read("release", &req.Release) {
			return req, false
		}
		return req, req.Release != nil
	case "program.activate", "program.rollback", "program.commit":
		req.ID, req.Version = fields.text("id"), fields.text("version")
		return req, len(fields) == 3 && programID.MatchString(req.ID) && programVersion.MatchString(req.Version)
	}
	return req, false
}

// The same admission lock protects Agent upgrades, open debug channels,
// pending logins and the bench stream. A form or dialog holds no connection.
func (a *agent) servePrograms(s *session, q programRequest) {
	a.mu.Lock()
	if a.updating || a.programBusy || len(a.slots) != 1 {
		a.mu.Unlock()
		s.event("program", "busy")
		return
	}
	a.programBusy = true
	a.mu.Unlock()
	defer func() { a.mu.Lock(); a.programBusy = false; a.mu.Unlock() }()
	store := a.programs
	for s.ctx.Err() == nil {
		switch q.Type {
		case "ping":
			s.event("connection", "pong")
		case "program.list":
			items, err := store.list()
			if err != nil {
				s.event("program", "storage")
				return
			}
			if s.send(map[string]any{"type": "program", "state": "listed", "items": items}) != nil {
				return
			}
		case "program.install":
			if !q.Release.verify(store.key) {
				s.event("program", "untrusted")
				return
			}
			if !s.receiveProgram(store, *q.Release) {
				return
			}
		case "program.activate", "program.rollback":
			set, success := store.activate, "activated"
			if q.Type == "program.rollback" {
				set, success = store.rollback, "rolled_back"
			}
			if err := set(q.ID, q.Version); err != nil {
				s.event("program", programFailure(err))
				return
			}
			s.event("program", success)
		default:
			s.event("program", "invalid")
			return
		}
		_ = s.ws.SetReadDeadline(time.Now().Add(90 * time.Second))
		var msg wire
		if input.Receive(s.ws, &msg) != nil || s.ctx.Err() != nil {
			return
		}
		next, ok := readProgramRequest(msg)
		if !ok {
			s.event("program", "invalid")
			return
		}
		q = next
	}
}

// Do not send file paths, archive filenames or errors from the OS to a browser.
func programFailure(err error) string {
	var pathError *os.PathError
	switch {
	case errors.Is(err, errProgramMismatch):
		return "mismatch"
	case errors.As(err, &pathError):
		return "storage"
	default:
		return "rejected"
	}
}

func (s *session) receiveProgram(store *programStore, rel programRelease) bool {
	fail := func(state string) bool { s.event("program", state); return false }
	if programDirectory(store.dir, true) != nil {
		return fail("storage")
	}
	file, err := os.CreateTemp(store.dir, ".upload-")
	if err != nil {
		return fail("storage")
	}
	defer os.Remove(file.Name())
	defer file.Close()
	// The payload may exceed the service memory limit. Store only bounded
	// frames, acknowledge each complete batch, and never resume a partial write.
	var received, ack int64
	end := time.Now().Add(15 * time.Minute)
	s.event("program", "receiving")
	for s.ctx.Err() == nil {
		until := time.Now().Add(30 * time.Second)
		if end.Before(until) {
			until = end
		}
		_ = s.ws.SetReadDeadline(until)
		var msg wire
		if input.Receive(s.ws, &msg) != nil || s.ctx.Err() != nil {
			return false
		}
		if msg.kind == websocket.TextFrame {
			q, ok := readProgramRequest(msg)
			if !ok {
				return fail("invalid")
			}
			if q.Type == "ping" {
				s.event("connection", "pong")
				continue
			}
			if q.Type != "program.commit" || q.ID != rel.ID || q.Version != rel.Version || received != rel.Size {
				return fail("invalid")
			}
			if _, err := store.installFrom(rel, file); err != nil {
				return fail(programFailure(err))
			}
			s.event("program", "installed")
			return true
		}
		length := int64(len(msg.data))
		if length == 0 || received+length > rel.Size || received+length-ack > programBatch {
			return fail("invalid")
		}
		if _, err := file.Write(msg.data); err != nil {
			return fail("storage")
		}
		received += length
		if received == rel.Size || received-ack == programBatch {
			if s.send(map[string]any{"type": "program", "state": "progress", "bytes": received}) != nil {
				return false
			}
			ack = received
		}
	}
	return false
}
