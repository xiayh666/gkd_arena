package main

import (
	"context"
	"net"
	"testing"
	"testing/synctest"
	"time"
)

func TestSelectedInterfaceAddress(t *testing.T) {
	addrs := []net.Addr{
		&net.IPNet{IP: net.ParseIP("100.64.10.1"), Mask: net.CIDRMask(10, 32)},
		&net.IPNet{IP: net.ParseIP("fd00::a"), Mask: net.CIDRMask(64, 128)},
	}
	for _, selected := range []string{"100.64.10.1", "fd00:0:0:0:0:0:0:a"} {
		if !selectedInterfaceAddress(selected, addrs) {
			t.Error("missing selected interface hint")
		}
	}
	for _, selected := range []string{"100.64.10.2", "fd00::b", "192.168.1.1", "192.0.2.1", "", "invalid"} {
		if selectedInterfaceAddress(selected, addrs) {
			t.Error("a subnet or unrecognized address must not produce an interface hint")
		}
	}
}

func TestWaitForPeerCandidates(t *testing.T) {
	for _, tc := range []struct {
		name        string
		completion  time.Duration
		wantElapsed time.Duration
	}{
		{"LAN without STUN", 0, 0},
		{"IPv6 or extra interface completes later", 250 * time.Millisecond, 250 * time.Millisecond},
		{"stalled discovery", 5 * time.Second, 4 * time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				gathered := make(chan struct{})
				start := time.Now()
				timer := time.AfterFunc(tc.completion, func() { close(gathered) })
				defer timer.Stop()
				if !waitForPeerCandidates(t.Context(), t.Context(), gathered) {
					t.Fatal("canceled active negotiation")
				}
				if elapsed := time.Since(start); elapsed != tc.wantElapsed {
					t.Fatalf("waited %v, want %v", elapsed, tc.wantElapsed)
				}
			})
		})
	}
}

func TestPeerCandidateCancellation(t *testing.T) {
	for _, who := range []string{"request", "session"} {
		t.Run(who, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				request, abort := context.WithCancel(t.Context())
				defer abort()
				session, shutdown := context.WithCancel(t.Context())
				defer shutdown()
				cancel := abort
				if who == "session" {
					cancel = shutdown
				}
				gathered := make(chan struct{})
				start := time.Now()
				time.AfterFunc(time.Millisecond, cancel)
				if waitForPeerCandidates(request, session, gathered) || time.Since(start) != time.Millisecond {
					t.Fatal("cancellation did not stop negotiation immediately")
				}
				close(gathered)
				if waitForPeerCandidates(request, session, gathered) {
					t.Fatal("completion overrode cancellation")
				}
			})
		})
	}
}
