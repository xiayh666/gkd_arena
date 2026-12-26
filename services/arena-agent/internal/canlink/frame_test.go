package canlink

import (
	"context"
	"strings"
	"testing"
)

func TestCompactFrames(t *testing.T) {
	for _, tc := range []struct {
		line string
		want Frame
	}{
		{"(2.1) can0 205#abCD", Frame{US: 2100000, Bus: "can0", ID: 0x205, Data: "ABCD"}},
		{"(2.123456789) can0 00000205#AA", Frame{US: 2123456, Bus: "can0", ID: 0x205, Extended: true, Data: "AA"}},
		{"(0.1) vcan1 001#R8", Frame{US: 100000, Bus: "vcan1", ID: 1, Remote: true, DLC: 8}},
		{"(0.1) can2 024##10102", Frame{US: 100000, Bus: "can2", ID: 0x24, FD: true, Flags: 1, Data: "0102"}},
		{"(1.0) can1 20000001#01", Frame{US: 1000000, Bus: "can1", ID: 1, Error: true, Data: "01"}},
	} {
		f, err := Parse(tc.line)
		if err != nil || f != tc.want {
			t.Errorf("parse %s: got %+v %v", tc.line, f, err)
		}
	}
	for _, bad := range []string{"", "bus down", "(1.1) can0 800#00", "(1.1) can0 011#AAZ0",
		"(1.1) can0 011#A", "(1.1) /can0 012#00", "(1.1) can0 001#R9", "(0.1) can1 20000001##10B",
		"(1.1) can0 011#001122334455667788", "(999999999999999999.1) can0 011#FF"} {
		if _, err := Parse(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestPumpPreservesSequenceAndReportsInvalidInput(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	logs := "status text\n" + strings.Repeat("(1.1) can0 002#3F\n", MaxRows+3)
	s := Read(ctx, strings.NewReader(logs))
	seq, total := uint64(0), 0
	err := s.Pump(ctx, func(p Packet) error {
		seq++
		total += len(p.Rows)
		if p.Seq != seq || p.Invalid != 1 || p.Dropped != 0 || len(p.Rows) > MaxRows {
			t.Fatal("unexpected envelope")
		}
		return nil
	})
	if err != nil || seq < 2 || total != MaxRows+3 {
		t.Fatalf("got %d frames in %d envelopes: %v", total, seq, err)
	}
}
