package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net"
	"os"
	"syscall"
	"time"

	"golang.org/x/net/websocket"
)

const (
	benchDirectory = "/run/arena-heavy"
	benchSocket    = benchDirectory + "/terminal.sock"
)

type benchFlight struct {
	request benchRequest
	started time.Time
	until   time.Time
}

// One instance per authenticated websocket. No state survives a disconnect.
// Only the terminal issues tickets, reserves a run and decides motor state.
type benchLink struct {
	id, sequence            int64
	snapshot                benchSnapshot
	ticket, lease           string
	ticketUntil, leaseUntil time.Time
	pending, release        *benchFlight
	released                bool
}

func (b *benchLink) deadline() time.Time {
	var deadline time.Time
	if b.pending != nil {
		deadline = b.pending.until
	} else if b.lease != "" {
		deadline = b.ticketUntil
	}
	if b.lease != "" && b.leaseUntil.Before(deadline) {
		deadline = b.leaseUntil
	}
	return deadline
}

func (b *benchLink) begin(q benchRequest, now time.Time) string {
	if q.id <= b.id || b.release != nil || (b.pending != nil && q.action != "release") ||
		(b.released && q.action != "state") {
		return "rejected"
	}
	if deadline := b.deadline(); !deadline.IsZero() && !now.Before(deadline) {
		return "expired"
	}
	if q.action == "send" || q.action == "claim" {
		if b.ticket == "" || q.ticket != b.ticket || !now.Before(b.ticketUntil) {
			return "expired"
		}
	}
	if q.action == "send" || q.action == "release" {
		if b.lease == "" || q.lease != b.lease {
			return "rejected"
		}
	}
	f := &benchFlight{q, now, now.Add(benchTicketLife)}
	switch q.action {
	case "claim":
		if b.lease != "" || b.snapshot.phase != "waiting" {
			return "rejected"
		}
	case "state":
		if b.lease != "" {
			return "rejected"
		}
	case "send":
		if q.sequence <= b.sequence {
			return "rejected"
		}
		if q.motion {
			if b.snapshot.phase != "active" || !now.Before(b.snapshot.feedbackUntil) {
				return "rejected"
			}
			for i, target := range q.pose {
				if target < b.snapshot.limits[i][0] || target > b.snapshot.limits[i][1] {
					return "rejected"
				}
			}
		}
		b.sequence = q.sequence
	case "release":
		f.until = now.Add(benchLeaseLife)
	default:
		return "rejected"
	}
	b.id, b.ticket = q.id, ""
	if b.pending != nil {
		// Release goes onto the stream immediately. Never wait for the send
		// response to forward it, and never expose that obsolete ticket.
		b.release = f
	} else {
		b.pending = f
	}
	return ""
}

func (b *benchLink) finish(raw []byte, now time.Time) (forward, stop bool) {
	if b.pending == nil || !now.Before(b.deadline()) {
		return false, true
	}
	// Time spent in the terminal or in transit never extends a deadline.
	q, started := b.pending.request, b.pending.started
	r, ok := readBenchResponse(raw, q, started)
	if !ok {
		return false, true
	}
	if r.state != "ok" {
		return b.release == nil, true
	}
	s := r.snapshot
	// Giving up a reservation before local activation rolls the run ID.
	abandoned := q.action == "release" && s.phase == "waiting"
	if b.snapshot.run != "" && (s.limits != b.snapshot.limits ||
		(abandoned && (b.snapshot.phase != "reserved" || s.run == b.snapshot.run)) ||
		(!abandoned && s.run != b.snapshot.run)) {
		return false, true
	}
	if b.release != nil {
		b.pending, b.release = b.release, nil
		return false, false
	}
	b.pending = nil
	b.snapshot, b.ticket = s, r.ticket
	b.ticketUntil = started.Add(benchTicketLife)
	switch q.action {
	case "claim", "send":
		if q.action == "claim" {
			b.lease = r.lease
		}
		b.leaseUntil = started.Add(benchLeaseLife)
	case "release":
		b.lease, b.released = "", true
	}
	return true, false
}

func dialBench(ctx context.Context) (net.Conn, error) {
	// The local operator owns these entries. The agent's supplementary group
	// may connect, but may neither replace the socket nor create a listener.
	dir, err := os.Lstat(benchDirectory)
	if err != nil || !dir.IsDir() || dir.Mode().Perm() != 0750 {
		return nil, os.ErrPermission
	}
	sock, err := os.Lstat(benchSocket)
	if err != nil || sock.Mode().Type() != os.ModeSocket || sock.Mode().Perm() != 0660 {
		return nil, os.ErrPermission
	}
	owner, dirOK := dir.Sys().(*syscall.Stat_t)
	endpoint, socketOK := sock.Sys().(*syscall.Stat_t)
	if !dirOK || !socketOK || owner.Uid == 0 || os.Geteuid() == 0 || int(owner.Uid) == os.Geteuid() ||
		owner.Uid != endpoint.Uid || owner.Gid != endpoint.Gid {
		return nil, os.ErrPermission
	}
	d := net.Dialer{Timeout: benchTicketLife}
	return d.DialContext(ctx, "unix", benchSocket)
}

func (s *session) serveBench(first []byte) {
	q, valid := readBenchRequest(first)
	if !valid || q.action != "state" {
		return
	}
	ws := s.ws
	ws.MaxPayloadBytes = benchRequestLimit
	// No other websocket writers are started on this dedicated connection.
	write := func(raw []byte) error {
		if err := ws.SetWriteDeadline(time.Now().Add(benchTicketLife)); err != nil {
			return err
		}
		return websocket.Message.Send(ws, string(raw))
	}
	conn, err := dialBench(s.ctx)
	if err != nil {
		_ = write(benchError(q.id, "unavailable"))
		return
	}
	requests := make(chan wire)
	go func() {
		defer s.cancel()
		for s.ctx.Err() == nil {
			var msg wire
			if ws.SetReadDeadline(time.Now().Add(90*time.Second)) != nil || input.Receive(ws, &msg) != nil {
				return
			}
			select {
			case requests <- msg:
			case <-s.ctx.Done():
				return
			}
		}
	}()
	relayBench(s.ctx, conn, first, requests, write)
	s.cancel()
	_ = ws.SetReadDeadline(time.Now())
}

func benchError(id int64, state string) []byte {
	data, _ := json.Marshal(map[string]any{"type": "bench", "id": id, "state": state})
	return data
}

func readBenchLines(ctx context.Context, conn net.Conn, lines chan<- []byte) {
	defer close(lines)
	reader := bufio.NewReaderSize(conn, benchResponseLimit+1)
	for {
		line, err := reader.ReadSlice('\n')
		if err != nil {
			return
		}
		select {
		case lines <- bytes.Clone(line[:len(line)-1]):
		case <-ctx.Done():
			return
		}
	}
}

// A stalled terminal must not prevent observing a browser disconnect. Closing
// this exact stream revokes ownership at the terminal, even during a send.
func relayBench(parent context.Context, conn net.Conn, first []byte, requests <-chan wire, write func([]byte) error) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	defer conn.Close()
	stopClosing := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stopClosing()
	var link benchLink
	forward := func(raw []byte) bool {
		q, ok := readBenchRequest(raw)
		if !ok || ctx.Err() != nil {
			return false
		}
		if failure := link.begin(q, time.Now()); failure != "" {
			// Revoke before reporting: an unresponsive browser must never
			// prolong ownership while the error response blocks.
			_ = conn.Close()
			_ = write(benchError(q.id, failure))
			return false
		}
		if conn.SetWriteDeadline(link.deadline()) != nil {
			return false
		}
		n, err := conn.Write(append(raw, '\n'))
		return err == nil && n == len(raw)+1
	}
	if !forward(first) {
		return
	}
	lines := make(chan []byte)
	go readBenchLines(ctx, conn, lines)
	for ctx.Err() == nil {
		var timeout <-chan time.Time
		if deadline := link.deadline(); !deadline.IsZero() {
			remaining := time.Until(deadline)
			if remaining <= 0 {
				return
			}
			timeout = time.After(remaining)
		}
		select {
		case <-timeout:
			return
		case <-ctx.Done():
			return
		case msg, ok := <-requests:
			if !ok {
				return
			}
			switch firstBenchMessage(msg) {
			case "ping":
				if write([]byte(`{"type":"connection","state":"pong"}`)) != nil {
					return
				}
			case "bench":
				if !forward(msg.data) {
					return
				}
			default:
				return
			}
		case raw, ok := <-lines:
			if !ok {
				return
			}
			show, stop := link.finish(raw, time.Now())
			if show && write(raw) != nil || stop {
				return
			}
		}
	}
}
