package main

import (
	"encoding/json"
	"net"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/logging"
	"github.com/pion/stun/v4"
	"github.com/pion/transport/v5/vnet"
	"github.com/pion/webrtc/v4"
)

// Two virtual hosts share a LAN. The browser sends the original offer
// immediately, without awaiting local discovery or providing its private IP.
// Only authenticated inbound ICE checks can supply its actual endpoint.
func TestHostFirstDirectTransfer(t *testing.T) {
	const browserIP, applianceIP = "192.168.35.10", "192.168.35.20"
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	lan, err := vnet.NewRouter(&vnet.RouterConfig{CIDR: "192.168.35.0/24", LoggerFactory: logging.NewDefaultLoggerFactory()})
	must(err)
	host := func(ip string) *vnet.Net {
		n, err := vnet.NewNet(&vnet.NetConfig{StaticIPs: []string{ip}})
		must(err)
		must(lan.AddNet(n))
		return n
	}
	browser, appliance := host(browserIP), host(applianceIP)
	var unexpected atomic.Bool
	lan.AddChunkFilter(func(c vnet.Chunk) bool {
		dst, ok := c.DestinationAddr().(*net.UDPAddr)
		if !ok || (dst.IP.String() != browserIP && dst.IP.String() != applianceIP) {
			unexpected.Store(true)
			return false
		}
		return true
	})
	must(lan.Start())
	t.Cleanup(func() { _ = lan.Stop() })

	g, _ := setup(t)
	g.peers.stun = "stun:192.168.35.30:3478"
	g.peers.interfaces = func() []peerInterface {
		return []peerInterface{testPeerInterface("eth0", applianceIP, 24, true)}
	}
	g.peers.hostSettings.SetNet(appliance)
	g.peers.hostSettings.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	g.peers.api = webrtc.NewAPI(webrtc.WithSettingEngine(g.peers.hostSettings))
	user := signin(t, g, "login", adminBody)
	session := call(t, g, user, "GET", "/api/account/session", "", 200)
	var info struct {
		Peer map[string]string `json:"peer"`
	}
	must(json.Unmarshal(session.Body.Bytes(), &info))
	if info.Peer["hostFirst"] != "v1" || info.Peer["stun"] != g.peers.stun {
		t.Fatal("missing host-first capability or full fallback")
	}

	se := webrtc.SettingEngine{}
	se.SetNet(browser)
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	se.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	pc, err := webrtc.NewAPI(webrtc.WithSettingEngine(se)).NewPeerConnection(webrtc.Configuration{})
	must(err)
	t.Cleanup(func() { _ = pc.Close() })
	ready, err := pc.CreateDataChannel("arena-ready", nil)
	must(err)
	hint := make(chan webrtc.DataChannelMessage, 1)
	ready.OnMessage(func(m webrtc.DataChannelMessage) { hint <- m })
	ready.OnOpen(func() { _ = ready.SendText("ok") })
	offer, err := pc.CreateOffer(nil)
	must(err)
	must(pc.SetLocalDescription(offer))
	// Even if the client adds a host and an ingress-matching srflx target,
	// neither may be used to initiate outbound checks on this round.
	const source = "192.0.2.10"
	sdp := offer.SDP + "a=candidate:1 1 udp 2130706431 192.168.35.99 7777 typ host\r\n" +
		"a=candidate:2 1 udp 1694498815 " + source + " 7777 typ srflx\r\n"
	request, err := json.Marshal(map[string]any{"sdp": sdp, "hostOnly": true})
	must(err)
	w := callFrom(t, g, user, "POST", "/api/account/peer", string(request), 200, source)
	var answer webrtc.SessionDescription
	must(json.Unmarshal(w.Body.Bytes(), &answer))
	if answer.Type != webrtc.SDPTypeAnswer || !strings.Contains(answer.SDP, "a=candidate:") {
		t.Fatal("missing host answer")
	}
	for _, line := range strings.Split(answer.SDP, "\r\n") {
		if !strings.HasPrefix(line, "a=candidate:") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 8 || fields[4] != applianceIP || fields[7] != "host" {
			t.Fatal("first round contained a non-physical or mapped candidate")
		}
	}
	must(pc.SetRemoteDescription(answer))
	select {
	case msg := <-hint:
		if !msg.IsString || string(msg.Data) != "lan" {
			t.Fatal("expected only the selected LAN label")
		}
	case <-time.After(8 * time.Second):
		t.Fatal("missing selected LAN hint")
	}
	checkTransfer(t, pc, resourceRequest{Path: "/api/library/resources/test/files/example.glb", Gzip: true}, nil, 200, strings.Repeat("mesh", 64*1024))
	if unexpected.Load() {
		t.Fatal("host-only negotiation contacted discovery or a client-supplied endpoint")
	}
}

// Test both peers behind distinct port-restricted NATs. Only the virtual
// STUN responder can be contacted initially. No packets leave this test.
func TestDirectTransferAcrossNAT(t *testing.T) {
	const browserIP, applianceIP, discoveryIP = "192.0.2.10", "192.0.2.20", "192.0.2.30"
	const discovery = "stun:" + discoveryIP + ":3478"
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	logger := logging.NewDefaultLoggerFactory()
	wan, err := vnet.NewRouter(&vnet.RouterConfig{CIDR: "192.0.2.0/24", LoggerFactory: logger})
	must(err)
	host := func(r *vnet.Router, ip string) *vnet.Net {
		n, err := vnet.NewNet(&vnet.NetConfig{StaticIPs: []string{ip}})
		must(err)
		must(r.AddNet(n))
		return n
	}
	endpoint := func(external, subnet string, appliance bool) *webrtc.API {
		router, err := vnet.NewRouter(&vnet.RouterConfig{
			CIDR: subnet + "0/24", StaticIPs: []string{external}, LoggerFactory: logger,
			NATType: &vnet.NATType{MappingBehavior: vnet.EndpointIndependent, FilteringBehavior: vnet.EndpointAddrPortDependent},
		})
		must(err)
		must(wan.AddRouter(router))
		se := webrtc.SettingEngine{}
		se.SetNet(host(router, subnet+"2"))
		se.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
		se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
		if appliance {
			se.DetachDataChannels()
			se.EnableDataChannelBlockWrite(true)
		}
		return webrtc.NewAPI(webrtc.WithSettingEngine(se))
	}
	browser := endpoint(browserIP, "10.10.0.", false)
	appliance := endpoint(applianceIP, "10.20.0.", true)
	srv, err := host(wan, discoveryIP).ListenPacket("udp4", discoveryIP+":3478")
	must(err)
	must(wan.Start())
	t.Cleanup(func() { _ = wan.Stop() })
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		buf := make([]byte, 2048)
		for {
			size, remote, err := srv.ReadFrom(buf)
			if err != nil {
				return
			}
			var request stun.Message
			if stun.Decode(buf[:size], &request) != nil || request.Type != stun.BindingRequest {
				continue
			}
			addr := remote.(*net.UDPAddr)
			reply, err := stun.Build(stun.NewTransactionIDSetter(request.TransactionID), stun.BindingSuccess,
				&stun.XORMappedAddress{IP: addr.IP, Port: addr.Port})
			if err != nil {
				t.Error(err)
				return
			}
			if _, err := srv.WriteTo(reply.Raw, remote); err != nil {
				return
			}
		}
	}()
	t.Cleanup(func() { _ = srv.Close(); <-stopped })
	g, _ := setup(t)
	g.peers.stun = discovery
	g.peers.api = appliance
	// A full (legacy or fallback) request must still discover the public
	// mapping even when the first-round capability is available.
	g.peers.interfaces = func() []peerInterface {
		return []peerInterface{testPeerInterface("eth0", "10.20.0.2", 24, true)}
	}
	user := signin(t, g, "login", adminBody)
	pc, err := browser.NewPeerConnection(webrtc.Configuration{ICEServers: []webrtc.ICEServer{{URLs: []string{discovery}}}})
	must(err)
	signalTestPeer(t, g, user, pc, browserIP)
	pair, err := pc.SCTP().Transport().ICETransport().GetSelectedCandidatePair()
	must(err)
	if pair == nil || pair.Remote.Address != applianceIP || pair.Remote.Typ == webrtc.ICECandidateTypeRelay || pair.Local.Typ == webrtc.ICECandidateTypeRelay {
		t.Fatal("expected a direct connection through both virtual NATs")
	}
	checkTransfer(t, pc, resourceRequest{Path: "/api/library/resources/test/files/example.glb", Gzip: true}, nil, 200, strings.Repeat("mesh", 64*1024))
}
