package main

import (
	"net"
	"strings"
	"testing"

	"github.com/pion/ice/v4"
	"github.com/pion/logging"
	"github.com/pion/stun/v4"
	"github.com/pion/transport/v5/vnet"
	"github.com/pion/webrtc/v4"
)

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
