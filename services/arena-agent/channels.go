package main

import (
	"arena-agent/internal/canlink"
	"bufio"
	"context"
	"errors"
	"io"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

type job struct{ cancel context.CancelFunc }

// A single authenticated transport has independent channels. Stopping a
// capture must never close a terminal or interrupt a shortcut.
func (s *session) startJob(slot **job, kind string, run func(context.Context, *ssh.Session) string) {
	s.mu.Lock()
	if *slot != nil {
		s.mu.Unlock()
		s.event(kind, "busy")
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	j := &job{cancel}
	*slot = j
	s.mu.Unlock()
	go func() {
		defer cancel()
		result := "failed"
		channel, err := s.client.NewSession()
		if err == nil {
			closeSession := context.AfterFunc(ctx, func() { _ = channel.Close() })
			if ctx.Err() == nil {
				result = run(ctx, channel)
			}
			closeSession()
			_ = channel.Close()
		}
		s.mu.Lock()
		if ctx.Err() != nil {
			result = "stopped"
		}
		*slot = nil
		s.mu.Unlock()
		s.event(kind, result)
	}()
}
func (s *session) stopJob(slot **job) {
	s.mu.Lock()
	if *slot != nil {
		(*slot).cancel()
	}
	s.mu.Unlock()
}
func captureCommand(allowed, buses []string) (string, bool) {
	if len(buses) == 0 || len(buses) > 8 || !unique(buses, func(bus string) bool {
		return busPattern.MatchString(bus) && slices.Contains(allowed, bus)
	}) {
		return "", false
	}
	return "command -v candump >/dev/null || exit 127; printf 'ARENA_CAN_V1\\n'; exec candump -L " + strings.Join(buses, " "), true
}

func (s *session) startMonitor(buses []string) {
	cmd, ok := captureCommand(s.config.Buses, buses)
	if !ok {
		s.event("can", "invalid")
		return
	}
	s.startJob(&s.monitor, "can", func(ctx context.Context, channel *ssh.Session) string {
		out, err := channel.StdoutPipe()
		if err != nil || channel.Start(cmd) != nil {
			return "failed"
		}
		timeout := time.AfterFunc(12*time.Second, func() { _ = channel.Close() })
		defer timeout.Stop()
		input := bufio.NewReaderSize(out, 4096)
		ready := false
		for range 16 {
			line, prefix, err := input.ReadLine()
			if prefix {
				return "failed"
			}
			if err != nil {
				break
			}
			if string(line) == "ARENA_CAN_V1" {
				ready = true
				break
			}
		}
		if ready {
			timeout.Stop()
			s.event("can", "connected")
			source := canlink.Read(ctx, input)
			err = source.Pump(ctx, func(p canlink.Packet) error {
				return s.send(struct {
					Type string `json:"type"`
					canlink.Packet
				}{"frames", p})
			})
			if err != nil {
				return "failed"
			}
		} else {
			_, _ = io.Copy(io.Discard, input)
		}
		err = channel.Wait()
		var status *ssh.ExitError
		if errors.As(err, &status) && status.ExitStatus() == 127 {
			return "no_candump"
		}
		if !ready || err != nil {
			return "bus_failed"
		}
		return "stopped"
	})
}

type limitedOutput struct {
	mu   sync.Mutex
	size int
	s    *session
}

func (w *limitedOutput) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	const max = 256 << 10
	if w.size+len(p) > max {
		return 0, errors.New("output too large")
	}
	w.size += len(p)
	if len(p) > 0 {
		if err := w.s.send(map[string]string{"type": "output", "text": string(p)}); err != nil {
			return 0, err
		}
	}
	return len(p), nil
}

// A click names an operator-defined action. The browser does not supply an
// executable, command-line arguments or a shell fragment.
func (s *session) runShortcut(id string) {
	i := slices.IndexFunc(s.config.Shortcuts, func(item shortcut) bool { return item.ID == id })
	if i < 0 {
		s.event("shortcut", "invalid")
		return
	}
	cmd := s.config.Shortcuts[i].Command
	s.startJob(&s.command, "shortcut", func(ctx context.Context, channel *ssh.Session) string {
		w := &limitedOutput{s: s}
		channel.Stdout = w
		channel.Stderr = w
		timeout := time.AfterFunc(30*time.Second, func() { _ = channel.Close() })
		defer timeout.Stop()
		s.event("shortcut", "running")
		if channel.Run(cmd) != nil {
			return "failed"
		}
		return "finished"
	})
}

type terminal struct {
	channel *ssh.Session
	input   io.WriteCloser
}

func dimensions(cols, rows int) (int, int) { return min(500, max(10, cols)), min(200, max(2, rows)) }
func (s *session) openTerminal(cols, rows int) {
	s.mu.Lock()
	if s.shell != nil {
		s.mu.Unlock()
		s.event("terminal", "busy")
		return
	}
	term := &terminal{}
	s.shell = term
	s.mu.Unlock()
	go func() {
		result := "failed"
		defer func() {
			s.mu.Lock()
			if s.shell == term {
				s.shell = nil
				s.mu.Unlock()
				s.event("terminal", result)
			} else {
				s.mu.Unlock()
			}
		}()
		channel, err := s.client.NewSession()
		if err != nil {
			return
		}
		defer channel.Close()
		in, err := channel.StdinPipe()
		if err != nil {
			return
		}
		out, err := channel.StdoutPipe()
		if err != nil {
			return
		}
		cols, rows = dimensions(cols, rows)
		if channel.RequestPty("xterm-256color", rows, cols, ssh.TerminalModes{ssh.ECHO: 1}) != nil || channel.Shell() != nil {
			return
		}
		s.mu.Lock()
		if s.shell != term {
			s.mu.Unlock()
			return
		}
		term.channel = channel
		term.input = in
		s.mu.Unlock()
		s.event("terminal", "open")
		buf := make([]byte, 16<<10)
		for {
			n, err := out.Read(buf)
			if n > 0 {
				s.mu.Lock()
				current := s.shell == term
				s.mu.Unlock()
				if !current || s.send(buf[:n]) != nil {
					return
				}
			}
			if err != nil {
				break
			}
		}
		if channel.Wait() == nil {
			result = "closed"
		}
	}()
}
func (s *session) writeTerminal(data []byte) bool {
	s.mu.Lock()
	term := s.shell
	if term == nil || term.input == nil {
		s.mu.Unlock()
		return false
	}
	in := term.input
	s.mu.Unlock()
	_, err := in.Write(data)
	return err == nil
}
func (s *session) resize(cols, rows int) {
	s.mu.Lock()
	if s.shell == nil || s.shell.channel == nil {
		s.mu.Unlock()
		return
	}
	channel := s.shell.channel
	s.mu.Unlock()
	cols, rows = dimensions(cols, rows)
	_ = channel.WindowChange(rows, cols)
}
func (s *session) closeTerminal() {
	s.mu.Lock()
	term := s.shell
	s.shell = nil
	var channel *ssh.Session
	if term != nil {
		channel = term.channel
	}
	s.mu.Unlock()
	if channel != nil {
		_ = channel.Close()
	}
	s.event("terminal", "closed")
}
