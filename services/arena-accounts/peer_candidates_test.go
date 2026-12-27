package main

import (
	"context"
	"errors"
	"maps"
	"net"
	"os"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	"github.com/pion/webrtc/v4"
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

func TestPhysicalPeerInterface(t *testing.T) {
	root := t.TempDir()
	const active = net.FlagUp | net.FlagBroadcast | net.FlagRunning
	for _, tc := range []struct {
		name         string
		flags        net.Flags
		device, want bool
	}{
		{"enp3s0", active, true, true},
		{"wlan0", active, true, true},
		{"enp4s0", active, false, false},
		{"custom-vpn", active, false, false},
		{"tap0", active | net.FlagPointToPoint, true, false},
		{"loopback", active | net.FlagLoopback, true, false},
		{"eth0", active &^ net.FlagRunning, true, false},
		{"eth1", active &^ net.FlagUp, true, false},
		{"wg0", active, true, false},
		{"tailscale0", active, true, false},
		{"veth9", active, true, false},
	} {
		if tc.device {
			if err := os.MkdirAll(filepath.Join(root, tc.name, "device"), 0700); err != nil {
				t.Fatal(err)
			}
		}
		if got := physicalInterface(net.Interface{Name: tc.name, Flags: tc.flags}, root); got != tc.want {
			t.Errorf("%s physical = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func testPeerInterface(name, ip string, bits int, physical bool) peerInterface {
	addr := net.ParseIP(ip)
	if v4 := addr.To4(); v4 != nil {
		addr = v4
	}
	return peerInterface{name: name, physical: physical, addrs: []net.Addr{
		&net.IPNet{IP: addr, Mask: net.CIDRMask(bits, len(addr)*8)},
	}}
}

func TestHostFirstUsesOnlyAvailableAllowedPhysicalInterfaces(t *testing.T) {
	const discovery = "stun:192.0.2.9:3478"
	wired := testPeerInterface("eth0", "192.168.3.8", 24, true)
	wifi := testPeerInterface("wlan0", "2001:db8:1::5", 64, true)
	vpn := testPeerInterface("tailscale0", "100.64.10.1", 32, false)
	down := testPeerInterface("enp4s0", "fe80::5", 64, true)
	for _, tc := range []struct {
		name    string
		stun    string
		primary string
		present []peerInterface
		want    map[string]bool
	}{
		{"already host only", "", "", []peerInterface{wired}, nil},
		{"VPN only", discovery, "", []peerInterface{vpn}, nil},
		{"no global unicast", discovery, "", []peerInterface{down}, nil},
		{"unknown", discovery, "", nil, nil},
		{"excluded adapter", discovery, "eth0", []peerInterface{wifi, vpn}, nil},
		{"explicit primary", discovery, "eth0", []peerInterface{wired, wifi, vpn}, map[string]bool{"eth0": true}},
		{"all physical", discovery, "", []peerInterface{wifi, wired, down, vpn}, map[string]bool{"eth0": true, "wlan0": true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			allow, err := (options{iceInterface: tc.primary, tailscale: true}).peerInterfaceFilter()
			if err != nil {
				t.Fatal(err)
			}
			p := &peerService{stun: tc.stun, allowInterface: allow, interfaces: func() []peerInterface { return tc.present }}
			if got := p.hostInterfaces(); !maps.Equal(got, tc.want) {
				t.Fatalf("host interfaces = %v, want %v", got, tc.want)
			}
			g := &gateway{peers: p}
			info, err := g.sessionInfo(nil, member{ID: 1, Access: "view"})
			if err != nil {
				t.Fatal(err)
			}
			config := info["peer"].(map[string]string)
			value, ok := config["hostFirst"]
			if ok != (len(tc.want) > 0) || (ok && value != "v1") || config["stun"] != tc.stun || config["fallback"] != "wss" {
				t.Errorf("unexpected peer capabilities: %v", config)
			}
			if !allow("tailscale0") {
				t.Error("first round changed the full negotiation's interfaces")
			}
		})
	}
}

func TestSelectedLANRequiresSamePhysicalSubnet(t *testing.T) {
	peers := &peerService{}
	for _, tc := range []struct {
		name, from, to string
		bits           int
		want           peerNetwork
	}{
		{"same Wi-Fi", "192.168.3.8", "192.168.3.42", 24, networkLAN},
		{"actual non octet mask", "172.20.2.1", "172.20.3.250", 23, networkLAN},
		{"adjacent subnet", "172.20.2.1", "172.20.3.250", 24, networkUnknown},
		{"same network prefix only", "10.1.1.2", "10.1.1.200", 25, networkUnknown},
		{"same machine", "192.168.3.8", "192.168.3.8", 24, networkUnknown},
		{"public IPv4", "192.0.2.8", "192.0.2.9", 24, networkUnknown},
		{"carrier NAT", "100.64.10.1", "100.64.10.2", 10, networkUnknown},
		{"multicast", "10.1.1.2", "224.1.1.2", 24, networkUnknown},
		{"network address", "10.1.1.2", "10.1.1.0", 25, networkUnknown},
		{"broadcast", "10.1.1.2", "10.1.1.127", 25, networkUnknown},
		{"no subnet", "10.1.1.2", "10.1.1.3", 0, networkUnknown},
		{"point to point", "10.1.1.2", "10.1.1.3", 31, networkUnknown},
		{"no remote IP", "10.1.1.2", "host.local", 24, networkUnknown},
		{"IPv6 ULA", "fd00:1::1", "fd00:1::2", 64, networkLAN},
		{"IPv6 campus", "2001:db8:1::1", "2001:db8:1::2", 64, networkLAN},
		{"IPv6 campus subnet", "2001:db8:1::1", "2001:db8:1::3", 80, networkLAN},
		{"IPv6 broad allocation", "2001:db8:1::1", "2001:db8:1::2", 48, networkUnknown},
		{"IPv6 next subnet", "2001:db8:1::1", "2001:db8:1:1::2", 64, networkUnknown},
		{"IPv6 link local", "fe80::1", "fe80::2", 64, networkUnknown},
		{"mixed families", "fd00::1", "10.0.0.2", 64, networkUnknown},
	} {
		t.Run(tc.name, func(t *testing.T) {
			local := &webrtc.ICECandidate{Address: tc.from, Protocol: webrtc.ICEProtocolUDP, Typ: webrtc.ICECandidateTypeHost}
			// The browser's host SDP candidates are stripped. Pion discovers
			// this peer-reflexive endpoint from inbound connectivity checks.
			remote := &webrtc.ICECandidate{Address: tc.to, Protocol: webrtc.ICEProtocolUDP, Typ: webrtc.ICECandidateTypePrflx}
			network := testPeerInterface("eth0", tc.from, tc.bits, true)
			if got := peers.pairNetwork(local, remote, []peerInterface{network}); got != tc.want {
				t.Errorf("selected network = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestPeerNetworkUsesOnlyTheSelectedEndpoints(t *testing.T) {
	const from, to = "192.168.1.2", "192.168.1.3"
	device := testPeerInterface("eth0", from, 24, true)
	local := webrtc.ICECandidate{Address: from, Typ: webrtc.ICECandidateTypeHost, Protocol: webrtc.ICEProtocolTCP}
	remote := webrtc.ICECandidate{Address: to, Typ: webrtc.ICECandidateTypeHost, Protocol: webrtc.ICEProtocolTCP}
	peers := &peerService{tailscale: true}
	if peers.pairNetwork(&local, &remote, []peerInterface{device}) != networkLAN {
		t.Fatal("ICE-TCP host pair missing LAN hint")
	}
	for _, interfaces := range [][]peerInterface{
		nil,
		{testPeerInterface("eth0", "192.168.1.9", 24, true)},
		{testPeerInterface("unknown", from, 24, false)},
		{device, testPeerInterface("wg0", from, 32, false)},
		{device, testPeerInterface("eth1", to, 32, true)},
		{device, testPeerInterface("wg0", "192.168.1.5", 24, false)},
	} {
		if peers.pairNetwork(&local, &remote, interfaces) != networkUnknown {
			t.Error("unselected, virtual or ambiguous interface reported as LAN")
		}
	}
	for _, modify := range []func(*webrtc.ICECandidate, *webrtc.ICECandidate){
		func(l, r *webrtc.ICECandidate) { l.Typ = webrtc.ICECandidateTypeSrflx },
		func(l, r *webrtc.ICECandidate) { l.Typ = webrtc.ICECandidateTypePrflx },
		func(l, r *webrtc.ICECandidate) { r.Typ = webrtc.ICECandidateTypeSrflx },
		func(l, r *webrtc.ICECandidate) { r.Typ = webrtc.ICECandidateTypeRelay },
		func(l, r *webrtc.ICECandidate) { r.Typ = webrtc.ICECandidateTypePrflx; r.RelatedAddress = "10.0.0.2" },
		func(l, r *webrtc.ICECandidate) { l.Protocol = webrtc.ICEProtocolUDP },
	} {
		l, r := local, remote
		modify(&l, &r)
		if peers.pairNetwork(&l, &r, []peerInterface{device}) != networkUnknown {
			t.Error("mapped, relayed or mismatched transport reported as LAN")
		}
	}
	local.Address = "100.64.3.5"
	all := []peerInterface{device, testPeerInterface("tailscale0", local.Address, 32, false)}
	if peers.pairNetwork(&local, &remote, all) != networkTailscale {
		t.Error("selected Tailscale interface lost its hint")
	}
	peers.tailscale = false
	if peers.pairNetwork(&local, &remote, all) != networkUnknown {
		t.Error("unexpected route hint for disabled Tailscale")
	}
}

func TestReadyNetworkDropsStalePairs(t *testing.T) {
	service := &peerService{}
	local := webrtc.ICECandidate{Address: "10.1.1.1", Port: 9000, Protocol: webrtc.ICEProtocolUDP, Typ: webrtc.ICECandidateTypeHost}
	remote := webrtc.ICECandidate{Address: "10.1.1.2", Port: 9001, Protocol: webrtc.ICEProtocolUDP, Typ: webrtc.ICECandidateTypePrflx}
	changed := remote
	changed.Port++
	for _, tc := range []struct {
		name    string
		current *webrtc.ICECandidatePair
		err     error
		want    peerNetwork
	}{
		{"selected", webrtc.NewICECandidatePair(&local, &remote), nil, networkLAN},
		{"port changed", webrtc.NewICECandidatePair(&local, &changed), nil, networkUnknown},
		{"disconnected", nil, nil, networkUnknown},
		{"missing remote", &webrtc.ICECandidatePair{Local: &local}, nil, networkUnknown},
		{"lookup failed", nil, errors.New("ICE unavailable"), networkUnknown},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pair := webrtc.NewICECandidatePair(&local, &remote)
			var err error
			get := func() (*webrtc.ICECandidatePair, error) { return pair, err }
			interfaces := func() []peerInterface {
				pair, err = tc.current, tc.err
				return []peerInterface{testPeerInterface("eth0", local.Address, 24, true)}
			}
			if got := service.networkSnapshot(get, interfaces); got != tc.want {
				t.Errorf("network = %v, want %v", got, tc.want)
			}
		})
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
