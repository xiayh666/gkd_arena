package main

import (
	"arena-agent/internal/release"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const updateExit = 75
const baseSlot = "base"

// The distribution's executable is an immutable fallback. Supervisor and
// worker both run as the same unprivileged service user. No sudo, shell or
// package extraction is involved in the update protocol.
func (u *updater) supervise(ctx context.Context, config string) error {
	active := filepath.Join(u.dir, "current")
	lock, err := os.OpenFile(filepath.Join(u.dir, "run.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return errors.New("another agent is using this directory")
	}
	for _, pattern := range []string{".transfer-*", ".meta-*"} {
		if entries, err := filepath.Glob(filepath.Join(u.dir, pattern)); err == nil {
			for _, path := range entries {
				_ = os.Remove(path)
			}
		}
	}
	raw, _ := os.ReadFile(active)
	slot := strings.TrimSpace(string(raw))
	if _, err := u.verifySlot(slot); err != nil {
		slot = baseSlot
	}
	current := slot
	for ctx.Err() == nil {
		path, version := "/proc/self/exe", release.Version
		if slot != baseSlot {
			m, err := u.verifySlot(slot)
			if err != nil {
				if slot == current {
					current = baseSlot
				}
				slot = current
				continue
			}
			path, version = u.binary(slot), m.Version
		}
		ready := false
		code, err := runAgent(ctx, path, config, slot, version, func() error {
			if slot != current {
				if err := replace(active, []byte(slot)); err != nil {
					return err
				}
				current = slot
				log.Printf("activated Arena Agent %s", version)
			}
			ready = true
			return nil
		})
		if ctx.Err() != nil {
			return nil
		}
		if !ready && slot != baseSlot {
			log.Print("candidate did not start, restoring previous agent")
			if current == slot {
				current = baseSlot
				_ = os.Remove(active)
			}
			slot = current
			continue
		}
		if code != updateExit || !ready {
			if err == nil {
				return nil
			}
			return err
		}
		slot = nextSlot(current)
		m, err := u.verifySlot(slot)
		if err != nil || !release.Newer(m.Version, version) {
			log.Print("rejected invalid staged release")
			slot = current
		}
	}
	return nil
}

func runAgent(ctx context.Context, path, config, slot, version string, activate func() error) (int, error) {
	r, w, err := os.Pipe()
	if err != nil {
		return -1, err
	}
	defer r.Close()
	child, stop := context.WithCancel(ctx)
	defer stop()
	cmd := exec.CommandContext(child, path, "--config", config, "--worker-slot", slot)
	cmd.Stderr, cmd.Stdout = os.Stderr, os.Stdout
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGTERM}
	cmd.ExtraFiles = []*os.File{w}
	err = cmd.Start()
	w.Close()
	if err != nil {
		return -1, err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	reported := make(chan bool, 1)
	go func() {
		b, err := io.ReadAll(io.LimitReader(r, 64))
		reported <- err == nil && string(b) == version
	}()
	timer := time.NewTimer(10 * time.Second)
	defer timer.Stop()
	var stable <-chan time.Time
	for {
		select {
		case err := <-done:
			return cmd.ProcessState.ExitCode(), err
		case ok := <-reported:
			if !ok {
				stop()
				<-done
				return -1, errors.New("worker did not confirm its version")
			}
			stable = time.After(1200 * time.Millisecond)
		case <-timer.C:
			stop()
			<-done
			return -1, errors.New("worker startup timed out")
		case <-stable:
			if err := activate(); err != nil {
				stop()
				<-done
				return -1, fmt.Errorf("activate: %w", err)
			}
			err := <-done
			return cmd.ProcessState.ExitCode(), err
		}
	}
}
