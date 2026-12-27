package main

import (
	"bufio"
	"context"
	"encoding/json"
	"os/exec"
	"testing"
	"time"
)

// Exercise both production parsers with their actual line protocol. Only the
// process guard uses wall time. Both lease clocks advance by synthetic steps.
func TestHeavyPythonTerminalContract(t *testing.T) {
	for _, outcome := range []string{"abandoned", "disabled", "unconfirmed"} {
		t.Run(outcome, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, "python3", "-I", "-B", "testdata/heavy_terminal.py", outcome)
			in, err := cmd.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			out, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() {
				_ = in.Close()
				if err := cmd.Wait(); err != nil && !t.Failed() {
					t.Errorf("Python terminal fixture failed: %v", err)
				}
			}()

			var link benchLink
			clock := time.Unix(0, 0)
			reader := bufio.NewReaderSize(out, benchResponseLimit+1)
			idle := [13]int{5: 2, 6: 2}
			step := func(delay time.Duration, action, phase string, values [13]int) {
				t.Helper()
				clock = clock.Add(delay)
				body := map[string]any{"action": action}
				request := map[string]any{"type": "bench", "id": link.id + 1, "request": body}
				if action == "send" || action == "claim" {
					request["ticket"] = link.ticket
				}
				if action == "send" || action == "release" {
					body["lease"] = link.lease
				}
				if action == "send" {
					body["sequence"], body["values"] = link.sequence+1, values
				}
				data, err := json.Marshal(request)
				q, ok := readBenchRequest(data)
				if err != nil || !ok || link.begin(q, clock) != "" {
					t.Fatalf("agent refused %s before %s", action, phase)
				}
				if _, err = in.Write(append(data, '\n')); err != nil {
					t.Fatalf("could not write %s", action)
				}
				line, err := reader.ReadSlice('\n')
				if err != nil {
					t.Fatalf("missing terminal reply to %s before %s", action, phase)
				}
				show, stop := link.finish(line[:len(line)-1], clock)
				if !show || stop || link.snapshot.phase != phase {
					t.Fatalf("terminal and agent disagree on %s before %s", action, phase)
				}
			}
			const pulse = 30 * time.Millisecond
			step(pulse, "state", "waiting", idle)
			run := link.snapshot.run
			step(time.Second, "state", "waiting", idle)
			step(pulse, "claim", "reserved", idle)
			step(pulse, "send", "reserved", idle)
			if outcome == "abandoned" {
				step(pulse, "release", "waiting", idle)
				if link.snapshot.run == run || !link.released {
					t.Fatal("a released reservation retained the previous run")
				}
				return
			}
			step(pulse, "send", "starting", idle)
			step(pulse, "send", "recovering", idle)
			step(pulse, "send", "active", idle)
			step(pulse, "send", "active", [13]int{4, -3, 0, 0, 2, 2, 2, 0, -1, 0, 0, 0, 12})
			step(pulse, "release", "stopping", idle)
			step(300*time.Millisecond, "state", outcome, idle)
			if link.snapshot.run != run || !link.released || link.lease != "" || !link.snapshot.feedbackUntil.IsZero() {
				t.Fatal("final readback must have the same run, no owner and no live feedback")
			}
		})
	}
}
