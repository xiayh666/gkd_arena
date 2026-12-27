package main

import (
	"bytes"
	"encoding/json"
	"io"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/net/websocket"
)

const (
	benchRequestLimit  = 2048
	benchResponseLimit = 4096
	benchMaxInteger    = 1<<53 - 1
	benchTicketLife    = 100 * time.Millisecond
	benchLeaseLife     = 500 * time.Millisecond
)

// Keep the original bytes for forwarding. Reject ambiguous JSON before either
// endpoint can interpret duplicate keys, case variants or a second line.
type benchObject map[string]json.RawMessage

func benchFields(raw []byte, allowed ...string) benchObject {
	if !utf8.Valid(raw) || bytes.ContainsAny(raw, "\r\n") {
		return nil
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	if tok, err := d.Token(); err != nil || tok != json.Delim('{') {
		return nil
	}
	fields := benchObject{}
	for d.More() {
		name, err := d.Token()
		key, ok := name.(string)
		if err != nil || !ok || !slices.Contains(allowed, key) || fields[key] != nil {
			return nil
		}
		var value json.RawMessage
		if d.Decode(&value) != nil {
			return nil
		}
		fields[key] = value
	}
	if tok, err := d.Token(); err != nil || tok != json.Delim('}') {
		return nil
	}
	if _, err := d.Token(); err != io.EOF {
		return nil
	}
	return fields
}

func (o benchObject) read(key string, dst any) bool {
	data := o[key]
	return data != nil && !bytes.Equal(data, []byte("null")) && json.Unmarshal(data, dst) == nil
}

func (o benchObject) text(key string) string {
	var s string
	if !o.read(key, &s) {
		return ""
	}
	return s
}

func validBenchHex(s string, length int) bool {
	if len(s) != length {
		return false
	}
	for _, c := range s {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

func firstBenchMessage(msg wire) string {
	if msg.kind != websocket.TextFrame || len(msg.data) > benchRequestLimit {
		return ""
	}
	obj := benchFields(msg.data, "type", "request", "id", "ticket")
	switch obj.text("type") {
	case "bench":
		return "bench"
	case "ping":
		if len(obj) == 1 {
			return "ping"
		}
	}
	return ""
}

type benchRequest struct {
	id, sequence          int64
	action, ticket, lease string
	pose                  [4]int
	motion                bool
}

func readBenchRequest(raw []byte) (benchRequest, bool) {
	var q benchRequest
	if len(raw) > benchRequestLimit {
		return q, false
	}
	envelope := benchFields(raw, "type", "id", "request", "ticket")
	if envelope.text("type") != "bench" || !envelope.read("id", &q.id) || q.id < 1 || q.id > benchMaxInteger {
		return q, false
	}
	body := benchFields(envelope["request"], "action", "sequence", "lease", "values")
	q.action = body.text("action")
	if q.action == "claim" || q.action == "send" {
		q.ticket = envelope.text("ticket")
		if !validBenchHex(q.ticket, 64) {
			return q, false
		}
	} else if envelope["ticket"] != nil {
		return q, false
	}
	switch q.action {
	case "state", "claim":
		return q, len(body) == 1
	case "release", "send":
		q.lease = body.text("lease")
		if !validBenchHex(q.lease, 64) {
			return q, false
		}
		if q.action == "release" {
			return q, len(body) == 2
		}
	default:
		return q, false
	}
	var values []*int
	if !body.read("sequence", &q.sequence) || q.sequence < 1 || q.sequence > benchMaxInteger ||
		!body.read("values", &values) || len(values) != 13 {
		return q, false
	}
	var frame [13]int
	for i, v := range values {
		if v == nil || *v < -660 || *v > 660 {
			return q, false
		}
		frame[i] = *v
	}
	idle := [13]int{5: 2, 6: 2}
	if frame == idle {
		return q, true
	}
	q.motion = true
	q.pose = [4]int{frame[0], frame[1], frame[4], frame[8]}
	return q, frame == [13]int{0: q.pose[0], 1: q.pose[1], 4: q.pose[2], 5: 2, 6: 2, 8: q.pose[3], 12: 12}
}

type benchSnapshot struct {
	run, phase    string
	limits        [4][2]int
	feedbackUntil time.Time
}

var invalidBenchMessage = regexp.MustCompile(`[\x00-\x1f\x7f\x{202a}-\x{202e}\x{2066}-\x{2069}]|[0-9a-fA-F]{64}`)

func readBenchSnapshot(raw []byte, now time.Time) (benchSnapshot, bool) {
	var s benchSnapshot
	o := benchFields(raw, "protocol", "run", "phase", "limits", "joints", "velocities", "ageMs", "message")
	s.run, s.phase = o.text("run"), o.text("phase")
	var message string
	if len(o) != 8 || o.text("protocol") != "heavy-left-v1" || !validBenchHex(s.run, 32) ||
		!o.read("message", &message) || utf8.RuneCountInString(message) > 160 ||
		strings.ContainsRune(message, utf8.RuneError) || invalidBenchMessage.MatchString(message) {
		return s, false
	}
	feedbackAllowed := false
	switch s.phase {
	case "starting", "active", "recovering":
		feedbackAllowed = true
	case "waiting", "reserved", "stopping", "disabled", "unconfirmed":
	default:
		return s, false
	}
	var bounds [][]*float64
	if !o.read("limits", &bounds) || len(bounds) != 4 {
		return s, false
	}
	for axis, pair := range bounds {
		if len(pair) != 2 {
			return s, false
		}
		for side, rad := range pair {
			if rad == nil || math.Abs(*rad) > math.Pi {
				return s, false
			}
			units := *rad * 660 / math.Pi
			if math.Abs(*rad-math.Round(units)*(math.Pi/660)) > 1e-12 {
				return s, false
			}
			s.limits[axis][side] = int(math.Round(units))
		}
		if s.limits[axis][0] >= s.limits[axis][1] {
			return s, false
		}
	}
	var age *int64
	var joints, velocities []*float64
	if json.Unmarshal(o["ageMs"], &age) != nil || (age != nil && (*age < 0 || *age > benchMaxInteger)) ||
		json.Unmarshal(o["joints"], &joints) != nil || json.Unmarshal(o["velocities"], &velocities) != nil {
		return s, false
	}
	if joints == nil && velocities == nil {
		return s, true
	}
	if !feedbackAllowed || age == nil || *age >= 200 || len(joints) != 4 || len(velocities) != 4 {
		return s, false
	}
	for i := range joints {
		if joints[i] == nil || velocities[i] == nil {
			return s, false
		}
	}
	s.feedbackUntil = now.Add(time.Duration(200-*age) * time.Millisecond)
	return s, true
}

type benchResponse struct {
	state, ticket, lease string
	snapshot             benchSnapshot
}

func readBenchResponse(raw []byte, q benchRequest, now time.Time) (benchResponse, bool) {
	var r benchResponse
	if len(raw) > benchResponseLimit {
		return r, false
	}
	o := benchFields(raw, "type", "id", "state", "ticket", "lease", "snapshot", "confirmation")
	var id int64
	if o.text("type") != "bench" || !o.read("id", &id) || id != q.id {
		return r, false
	}
	if o["snapshot"] != nil {
		var ok bool
		if r.snapshot, ok = readBenchSnapshot(o["snapshot"], now); !ok {
			return r, false
		}
	}
	r.state = o.text("state")
	if o["confirmation"] != nil && (q.action != "claim" || r.state != "ok") {
		return r, false
	}
	switch r.state {
	case "unavailable", "busy", "expired", "rejected":
		return r, o["ticket"] == nil && o["lease"] == nil
	case "ok":
		if o["snapshot"] == nil {
			return r, false
		}
	default:
		return r, false
	}
	if q.action != "release" {
		r.ticket = o.text("ticket")
		if !validBenchHex(r.ticket, 64) || r.ticket == q.ticket {
			return r, false
		}
	} else if o["ticket"] != nil {
		return r, false
	}
	switch q.action {
	case "claim":
		r.lease = o.text("lease")
		return r, validBenchHex(r.lease, 64) && r.lease != r.ticket && r.snapshot.phase == "reserved" &&
			validBenchHex(o.text("confirmation"), 6)
	case "send":
		switch r.snapshot.phase {
		case "reserved", "starting", "active", "recovering":
		default:
			return r, false
		}
	case "release":
		switch r.snapshot.phase {
		case "waiting", "stopping", "disabled", "unconfirmed":
		default:
			return r, false
		}
	}
	return r, o["lease"] == nil
}
