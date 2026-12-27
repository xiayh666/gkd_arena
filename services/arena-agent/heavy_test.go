package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"math"
	"net"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"golang.org/x/net/websocket"
)

// Pure protocol fixtures. These tests never dial the production socket, use
// SSH, open a port or rely on the machine's clock or devices.
var (
	testRun    = strings.Repeat("1", 32)
	testLease  = strings.Repeat("a", 64)
	testTicket = strings.Repeat("b", 64)
	nextTicket = strings.Repeat("c", 64)
)

const testState = `{"type":"bench","id":1,"request":{"action":"state"}}`

func TestHeavyAccessAndChannel(t *testing.T) {
	c := config{Users: []string{"operator", "observer"}, Origins: []string{"https://example.org"},
		Listen: "127.0.0.1:1234", BehindTLS: true, SSHPort: 22, HostPublicKey: "fixture.pub"}
	if c.validate() != nil || len(c.HeavyLeftUsers) != 0 {
		t.Fatal("optional capability must default to off")
	}
	for _, names := range [][]string{{"root"}, {"guest"}, {"operator", "operator"}, {"*"}} {
		c.HeavyLeftUsers = names
		if c.validate() == nil {
			t.Fatal("invalid operator list accepted")
		}
	}
	c.HeavyLeftUsers = []string{"operator"}
	if c.validate() != nil {
		t.Fatal("an explicit subset of SSH users should work")
	}
	if firstBenchMessage(wire{websocket.TextFrame, []byte(testState)}) != "bench" ||
		firstBenchMessage(wire{websocket.TextFrame, []byte(`{"type":"ping"}`)}) != "ping" ||
		firstBenchMessage(wire{websocket.BinaryFrame, []byte(testState)}) != "" {
		t.Fatal("wrong websocket channel")
	}
	for _, kind := range []string{"terminal.open", "can.start", "shortcut.run", "update.begin", "login"} {
		if firstBenchMessage(wire{websocket.TextFrame, []byte(`{"type":"` + kind + `"}`)}) != "" {
			t.Fatal("mixed tools on a bench connection")
		}
	}
}

func TestHeavyRequestShape(t *testing.T) {
	idle := `[0,0,0,0,0,2,2,0,0,0,0,0,0]`
	target := `[-660,1,0,0,23,2,2,0,660,0,0,0,12]`
	send := `{"type":"bench","id":3,"ticket":"` + testTicket + `","request":{"action":"send","lease":"` + testLease + `","sequence":1,"values":` + target + `}}`
	for _, values := range []string{idle, target} {
		q, ok := readBenchRequest([]byte(strings.Replace(send, target, values, 1)))
		if !ok || q.motion != (values == target) || q.motion && q.pose != [4]int{-660, 1, 23, 660} {
			t.Fatal("valid operator frame rejected")
		}
	}
	for _, bad := range []string{
		testState + "{}", testState + "\n", strings.Repeat(" ", 2048) + testState,
		`{"type":"bench","id":1,"id":2,"request":{"action":"state"}}`,
		`{"type":"bench","id":1,"request":{"action":"state","\u0061ction":"state"}}`,
		`{"type":"bench","id":1,"request":{"action":"state","lease":null}}`,
		`{"type":"bench","id":1,"request":{"action":"claim"}}`,
		`{"type":"bench","id":1,"ticket":null,"request":{"action":"state"}}`,
		`{"type":"bench","id":1,"request":{"action":"start"}}`,
		`{"type":"bench","id":1,"request":{"action":"state"},"socket":"/tmp/other"}`,
		strings.Replace(send, "-660", "-661", 1), strings.Replace(send, "-660", "null", 1),
		strings.Replace(send, "-660", "0.5", 1), strings.Replace(send, "1,0,0,23", "1,0,1,23", 1),
		strings.Replace(send, "2,2", "1,2", 1), strings.Replace(send, ",12]", ",0]", 1),
		strings.Replace(send, ",12]", ",0,12]", 1), strings.Replace(send, ",12]", "]", 1),
		strings.Replace(send, testTicket, strings.ToUpper(testTicket), 1),
		strings.Replace(send, testLease, testLease[:63], 1),
		strings.Replace(send, `"sequence":1`, `"sequence":0`, 1),
		strings.Replace(send, `"id":3`, `"id":9007199254740992`, 1),
	} {
		if _, ok := readBenchRequest([]byte(bad)); ok {
			t.Fatal("malformed or unsafe bench request accepted")
		}
	}
}

func testBenchReply(id int64, phase, ticket string) []byte {
	bound := [2]float64{-math.Pi / 2, math.Pi / 2}
	s := map[string]any{"protocol": "heavy-left-v1", "run": testRun, "phase": phase,
		"limits": [4][2]float64{bound, bound, bound, bound}, "message": "fixture",
		"joints": nil, "velocities": nil, "ageMs": nil}
	if phase == "active" || phase == "recovering" {
		s["joints"], s["velocities"], s["ageMs"] = [4]int{}, [4]int{}, 150
	}
	r := map[string]any{"type": "bench", "id": id, "state": "ok", "snapshot": s}
	if ticket != "" {
		r["ticket"] = ticket
	}
	if phase == "reserved" {
		r["lease"] = testLease
		r["confirmation"] = "b2c3d4"
	}
	data, _ := json.Marshal(r)
	return data
}

func TestHeavyRejectsInvalidTerminalReplies(t *testing.T) {
	q := benchRequest{id: 1, action: "state"}
	reply := string(testBenchReply(1, "active", testTicket))
	for _, pair := range [][2]string{
		{`"state":"ok"`, `"state":"ok","state":"rejected"`}, {`"id":1`, `"ID":1`},
		{`"id":1`, `"id":2`}, {`"state":"ok"`, `"state":"busy"`},
		{`"ageMs":150`, `"ageMs":200`}, {`"ageMs":150`, `"ageMs":null`},
		{`"ageMs":150`, `"ageMs":150,"operator":"bad"`},
		{`"id":1`, `"id":1,"confirmation":"123abc"`},
		{"active", "disabled"}, {"active", "unknown"},
		{`"velocities":[0,0,0,0]`, `"velocities":null`}, {"[0,0,0,0]", "[0,null,0,0]"},
		{"fixture", strings.Repeat("测", 161)}, {"fixture", testLease}, {"fixture", `\u202e`},
		{"1.5707963267948966", "1.123"}, {testRun, "run"}, {testTicket, "bad"},
	} {
		bad := strings.Replace(reply, pair[0], pair[1], 1)
		if bad == reply {
			t.Fatal("invalid fixture mutation")
		}
		if _, ok := readBenchResponse([]byte(bad), q, time.Time{}); ok {
			t.Fatal("accepted an invalid terminal reply")
		}
	}
}

func TestHeavyClaimNeedsIndependentConfirmation(t *testing.T) {
	q := benchRequest{id: 1, action: "claim"}
	reply := string(testBenchReply(1, "reserved", testTicket))
	for _, code := range []string{"", "b2c3d", "b2c3d4e", "ghijkl"} {
		if _, ok := readBenchResponse([]byte(strings.Replace(reply, "b2c3d4", code, 1)), q, time.Now()); ok {
			t.Fatal("claim receipt with invalid confirmation accepted")
		}
	}
}

func TestHeavyLeaseAndPriorityRelease(t *testing.T) {
	var link benchLink
	now := time.Unix(100, 0)
	step := func(q benchRequest, phase, ticket string) {
		t.Helper()
		if link.begin(q, now) != "" {
			t.Fatal("valid request refused")
		}
		if show, stop := link.finish(testBenchReply(q.id, phase, ticket), now); !show || stop {
			t.Fatal("valid response refused")
		}
	}
	step(benchRequest{id: 1, action: "state"}, "waiting", testTicket)
	claim := benchRequest{id: 2, action: "claim", ticket: testTicket}
	var stranger benchLink
	if stranger.begin(claim, now) == "" || link.begin(claim, now.Add(benchTicketLife)) == "" {
		t.Fatal("foreign or expired ticket accepted")
	}
	step(claim, "reserved", nextTicket)
	idle := benchRequest{id: 3, action: "send", ticket: nextTicket, lease: testLease, sequence: 1}
	motion := idle
	motion.motion = true
	if link.begin(motion, now) == "" {
		t.Fatal("motion accepted during reservation")
	}
	step(idle, "recovering", testTicket)
	motion.id, motion.sequence, motion.ticket = 4, 2, testTicket
	if link.begin(motion, now) == "" {
		t.Fatal("motion accepted while recovering")
	}
	idle.id, idle.sequence, idle.ticket = 4, 2, testTicket
	step(idle, "active", nextTicket)
	motion.id, motion.sequence, motion.ticket = 5, 3, nextTicket
	for _, change := range []func(*benchRequest){
		func(q *benchRequest) { q.id-- }, func(q *benchRequest) { q.sequence-- },
		func(q *benchRequest) { q.lease = testTicket }, func(q *benchRequest) { q.ticket = testTicket },
		func(q *benchRequest) { q.pose[1] = 331 },
	} {
		bad := motion
		change(&bad)
		if link.begin(bad, now) == "" {
			t.Fatal("replay, wrong handle or out-of-bounds pose accepted")
		}
	}
	if link.begin(motion, now.Add(50*time.Millisecond)) == "" {
		t.Fatal("stale feedback accepted")
	}
	motion.pose[1] = 330
	if link.begin(motion, now) != "" || link.begin(benchRequest{id: 6, action: "state"}, now) == "" {
		t.Fatal("unexpected request concurrency")
	}
	if link.begin(benchRequest{id: 6, action: "release", lease: testLease}, now) != "" {
		t.Fatal("release blocked by in-flight send")
	}
	if show, stop := link.finish(testBenchReply(5, "active", testTicket), now); show || stop {
		t.Fatal("obsolete receipt should be discarded")
	}
	if show, stop := link.finish(testBenchReply(6, "stopping", ""), now); !show || stop {
		t.Fatal("release receipt was lost")
	}
	step(benchRequest{id: 7, action: "state"}, "unconfirmed", testTicket)
	if link.begin(benchRequest{id: 8, action: "claim", ticket: testTicket}, now) == "" {
		t.Fatal("a released connection cannot reserve again")
	}
}

func TestHeavySocketLifecycle(t *testing.T) {
	for _, scenario := range []string{"disconnect", "timeout", "oversize", "wrong-run", "mixed"} {
		t.Run(scenario, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				agent, terminal := net.Pipe()
				defer terminal.Close()
				commands := make(chan wire)
				frames := make(chan []byte, 2)
				done := make(chan struct{})
				go func() {
					defer close(done)
					relayBench(ctx, agent, []byte(testState), commands, func(data []byte) error {
						frames <- data
						return nil
					})
				}()
				reader := bufio.NewReader(terminal)
				if line, err := reader.ReadString('\n'); err != nil || line != testState+"\n" {
					t.Fatal("request changed or missing")
				}
				switch scenario {
				case "disconnect":
					cancel()
				case "timeout":
					time.Sleep(benchTicketLife)
				case "oversize":
					_, _ = terminal.Write(bytes.Repeat([]byte{' '}, benchResponseLimit+1))
				case "wrong-run", "mixed":
					reply := testBenchReply(1, "waiting", testTicket)
					if _, err := terminal.Write(append(reply, '\n')); err != nil || !bytes.Equal(<-frames, reply) {
						t.Fatal("response changed or missing")
					}
					if scenario == "mixed" {
						commands <- wire{websocket.TextFrame, []byte(`{"type":"terminal.open"}`)}
						break
					}
					commands <- wire{websocket.TextFrame, []byte(strings.Replace(testState, "1", "2", 1))}
					if _, err := reader.ReadString('\n'); err != nil {
						t.Fatal("could not refresh state")
					}
					changed := bytes.Replace(testBenchReply(2, "waiting", nextTicket), []byte(testRun), bytes.Repeat([]byte{'2'}, 32), 1)
					_, _ = terminal.Write(append(changed, '\n'))
				}
				<-done
				if _, err := reader.ReadByte(); err != io.EOF || len(frames) != 0 {
					t.Fatal("stream left open, retried or forwarded untrusted input")
				}
			})
		})
	}
}
