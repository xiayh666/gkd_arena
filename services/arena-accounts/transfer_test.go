package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/pion/datachannel"
	"github.com/pion/webrtc/v4"
)

type readyRecorder struct {
	datachannel.ReadWriteCloserDeadliner
	messages []string
	ack      bool
}

func (c *readyRecorder) SetWriteDeadline(time.Time) error { return nil }
func (c *readyRecorder) SetReadDeadline(time.Time) error  { return nil }
func (c *readyRecorder) WriteDataChannel(payload []byte, text bool) (int, error) {
	if !text || c.ack {
		return 0, io.ErrClosedPipe
	}
	c.messages = append(c.messages, string(payload))
	return len(payload), nil
}
func (c *readyRecorder) ReadDataChannel(dst []byte) (int, bool, error) {
	c.ack = true
	return copy(dst, "ok"), true, nil
}

func TestReadyChannelSendsOnlyOptionalNetworkLabels(t *testing.T) {
	for _, tc := range []struct {
		network peerNetwork
		want    string
	}{
		{networkLAN, "lan"},
		{networkTailscale, "tailscale"},
		{networkUnknown, ""},
		{peerNetwork(99), ""},
	} {
		ch := &readyRecorder{}
		readyChannel(ch, tc.network)
		if !ch.ack || (tc.want == "" && len(ch.messages) != 0) ||
			(tc.want != "" && (len(ch.messages) != 1 || ch.messages[0] != tc.want)) {
			t.Errorf("network %d sent %q, ack = %t", tc.network, ch.messages, ch.ack)
		}
	}
}

var testWorker = strings.Repeat("/* fixture */", 4096)
var testWorkerURL = "/engines/arena-mujoco-" + strings.Repeat("a", 64) + ".js"

var testAgentBinary = strings.Repeat("agent fixture", 4096)
var testAgentURL = "/agents/arena-agent-linux-amd64-" + strings.Repeat("a", 64) + ".bin"
var testInstallURL = "/agents/arena-agent-linux-arm64-" + strings.Repeat("b", 64) + ".tar.gz"

var cardGLB = "glTF\x02\x00\x00\x00\x14\x04\x00\x00\x00\x04\x00\x00JSON" + fmt.Sprintf("%-1024s", `{"asset":{"version":"2.0"}}`)

func TestOverlayIsOptIn(t *testing.T) {
	for _, tc := range []struct {
		cfg             options
		allowed, denied []string
	}{
		{options{}, []string{"eth0", "wlan0"}, []string{"tailscale0", "docker0", "lo", "wg0", "tun0"}},
		{options{iceInterface: "eth0"}, []string{"eth0"}, []string{"tailscale0", "wlan0", "lo"}},
		{options{iceInterface: "eth0", tailscale: true}, []string{"eth0", "tailscale0"}, []string{"tailscale1", "wg0", "docker0", "wlan0"}},
		{options{tailscale: true}, []string{"eth0", "tailscale0"}, []string{"tailscale1", "tun0", "veth1"}},
		{options{iceInterfaces: "wg0,tun1,wg0"}, []string{"eth0", "wlan0", "wg0", "tun1"}, []string{"wg01", "tun0", "tailscale0", "docker0", "lo"}},
		{options{iceInterface: "eth0", iceInterfaces: "wg0,tailscale0"}, []string{"eth0", "wg0", "tailscale0"}, []string{"wlan0", "tailscale1", "wg1", "tun0"}},
		{options{iceInterface: "eth0", iceInterfaces: "tun0", tailscale: true}, []string{"eth0", "tun0", "tailscale0"}, []string{"wlan0", "tun1", "wg0"}},
	} {
		allowed, err := tc.cfg.peerInterfaceFilter()
		if err != nil {
			t.Fatal(err)
		}
		for _, name := range tc.allowed {
			if !allowed(name) {
				t.Errorf("%s omitted", name)
			}
		}
		for _, name := range tc.denied {
			if allowed(name) {
				t.Errorf("%s unexpectedly advertised", name)
			}
		}
	}
}

func TestOptionalPeerInterfaces(t *testing.T) {
	cfg := options{
		upstream: "http://localhost", library: "http://localhost",
		iceInterfaces: "wg-late,tun-late,tailscale0",
	}
	// No network interface lookup or listener is needed for optional names.
	p, err := newPeerService(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer p.close()
	if !p.tailscale {
		t.Fatal("configured tailscale0 should allow a selected-route hint")
	}
	for _, invalid := range []string{
		",wg0", "wg0,", "wg0,,tun0", "wg0, tun0", "wg*", "wg/0", "wg0\nOTHER=1",
		".", "..", strings.Repeat("a", 16), "lo", "br-test", "veth1", "docker0", "virbr0", "podman0",
	} {
		cfg.iceInterfaces = invalid
		if _, err := cfg.peerInterfaceFilter(); err == nil {
			t.Errorf("accepted optional interface list %q", invalid)
		}
	}
}

func TestPeerRoutePermissions(t *testing.T) {
	g, _ := setup(t)
	for _, tc := range []struct {
		request resourceRequest
		want    string
	}{
		{resourceRequest{Path: "/previews"}, "view"},
		{resourceRequest{Path: testWorkerURL}, "workspace"},
		{resourceRequest{Path: testAgentURL}, "workspace"},
		{resourceRequest{Path: testInstallURL}, "workspace"},
		{resourceRequest{Path: "/programs/index.json"}, "vehicle-programs"},
		{resourceRequest{Path: "/programs/control-amd64-" + strings.Repeat("a", 64) + ".tar.gz"}, "vehicle-programs"},
		{resourceRequest{Path: "/programs/../private-amd64-" + strings.Repeat("a", 64) + ".tar.gz"}, ""},
		{resourceRequest{Path: "/programs/control-amd64-" + strings.Repeat("a", 64) + ".tar.gz", Offset: 1}, ""},
		{resourceRequest{Path: "/programs/index.json?private=true"}, ""},
		{resourceRequest{Path: "/programs/%69ndex.json"}, ""},
		{resourceRequest{Path: "/programs/index.json", Upload: 1}, ""},
		{resourceRequest{Path: "/programs/control-amd64-" + strings.Repeat("a", 63) + ".tar.gz"}, ""},
		{resourceRequest{Path: testAgentURL, Offset: 1}, ""},
		{resourceRequest{Path: testAgentURL, Upload: 1}, ""},
		{resourceRequest{Path: testAgentURL + "?file=x"}, ""},
		{resourceRequest{Path: strings.Replace(testAgentURL, "amd64", "other", 1)}, ""},
		{resourceRequest{Path: strings.Replace(testAgentURL, ".bin", ".json", 1)}, ""},
		{resourceRequest{Path: "/agents/../server"}, ""},
		{resourceRequest{Path: testWorkerURL + "?version=x"}, ""},
		{resourceRequest{Path: testWorkerURL, Offset: 2}, ""},
		{resourceRequest{Path: testWorkerURL, Upload: 4}, ""},
		{resourceRequest{Path: strings.Replace(testWorkerURL, "mujoco", "other", 1)}, ""},
		{resourceRequest{Path: "/engines/arena-mujoco-abc.js"}, ""},
		{resourceRequest{Path: "/engines/../site-ui/index.js"}, ""},
		{resourceRequest{Path: "/device-previews/motor.glb"}, "workspace"},
		{resourceRequest{Path: "/device-previews/not-in-catalog.glb"}, ""},
		{resourceRequest{Path: "/device-previews/motor.glb", Offset: 1}, ""},
		{resourceRequest{Path: "/device-previews/motor.glb?a=1"}, ""},
		{resourceRequest{Path: "/device-previews/../motor.glb"}, ""},
		{resourceRequest{Path: "/browser-index"}, "download"},
		{resourceRequest{Path: "/api/library/resources?q=heavy"}, "view"},
		{resourceRequest{Path: "/api/library/resources/world/files?offset=20"}, "view"},
		{resourceRequest{Path: "/api/library/resources/world/files/model.stl?revision=1"}, "download"},
		{resourceRequest{Path: "/api/library/resources/world/download"}, "download"},
		{resourceRequest{Path: "/assets/robot.glb?t=1"}, "download"},
		{resourceRequest{Path: "/assets/robots/imported-edges.json"}, "workspace"},
		{resourceRequest{Path: "/assets/devices/dji-gm6020.png"}, "workspace"},
		{resourceRequest{Path: "/api/v1/robot-models/upload/step/mm", Upload: maxUpload}, "workspace"},
		{resourceRequest{Path: "/api/v1/robot-models/upload/stl/cm", Upload: 1}, "workspace"},
		{resourceRequest{Path: "/api/v1/experiments/obstacles/simulate", Simulation: json.RawMessage(`{"density":2,"seed":0}`)}, "workspace"},
		{resourceRequest{Path: "/api/v1/robot-models/upload/step/mm", Upload: maxUpload + 1}, ""},
		{resourceRequest{Path: "/api/v1/robot-models/upload/step/mm"}, ""},
		{resourceRequest{Path: "/api/library/resources/world/download", Offset: 2}, ""},
		{resourceRequest{Path: "/api/library/resources", Upload: 5}, ""},
		{resourceRequest{Path: "/api/library/resources", Offset: -1}, ""},
		{resourceRequest{Path: "/api/account/session"}, ""},
		{resourceRequest{Path: "/api/v1/project"}, ""},
		{resourceRequest{Path: "/api/v1/resources/objects/private"}, ""},
		{resourceRequest{Path: "/assets/internal.stl"}, ""},
		{resourceRequest{Path: "/assets/robots/../example.glb"}, ""},
		{resourceRequest{Path: "https://assets.invalid/assets/robot.glb"}, ""},
	} {
		route, ok := g.routeResource(tc.request)
		if ok != (tc.want != "") || route.access != tc.want {
			t.Errorf("path %s got %q, want %q", tc.request.Path, route.access, tc.want)
		}
	}
}

func TestDirectSignaling(t *testing.T) {
	g, _ := setup(t)
	call(t, g, nil, "POST", "/api/account/peer", "{}", 401)
	m := signin(t, g, "register", signup)
	call(t, g, m, "POST", "/api/account/peer", "{}", 403)
	a := signin(t, g, "login", adminBody)
	call(t, g, a, "POST", "/api/account/peer", `{"sdp":"m=audio 9 UDP/TLS/RTP/SAVPF 0"}`, 400)
	call(t, g, a, "POST", "/api/account/peer", `{"sdp":"","urls":[]}`, 400)
	call(t, g, a, "POST", "/api/account/peer", `{"sdp":"","hostOnly":"true"}`, 400)
	const hostOnly = `{"sdp":"m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n","hostOnly":true}`
	call(t, g, nil, "POST", "/api/account/peer", hostOnly, 401)
	call(t, g, m, "POST", "/api/account/peer", hostOnly, 403)
	// With no STUN configured, host-only negotiation is already the default.
	// A stale first-round request must neither open another peer nor retain a slot.
	call(t, g, a, "POST", "/api/account/peer", hostOnly, 503)
	if g.peers.count != 0 {
		t.Error("unavailable host negotiation retained a connection slot")
	}
	const frame = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n"
	const candidates = "a=candidate:10 1 udp 1 192.0.2.1 12345 typ srflx\r\na=candidate:11 1 udp 2 192.0.2.2 12345 typ srflx\r\na=candidate:21 1 udp 1 192.0.2.1 12345 typ relay\r\na=candidate:22 1 udp 2 192.168.1.2 12345 typ host\r\n"
	actual, ok := dataOffer(frame+candidates, "192.0.2.1")
	if !ok || strings.Count(actual, "a=candidate:") != 1 || !strings.Contains(actual, "192.0.2.1 12345 typ srflx") {
		t.Fatal("non-direct ICE candidate retained")
	}
	if out, ok := dataOffer(frame+candidates, ""); !ok || out != frame {
		t.Fatal("unexpected candidate without trusted public IP")
	}
	if _, ok := dataOffer(frame+frame, ""); ok {
		t.Fatal("multiple transports accepted")
	}
	if _, err := newPeerService(options{library: g.peers.store, stun: "turn:relay.invalid:3478"}); err == nil {
		t.Fatal("relay not allowed")
	}
	for i := 0; i < 6; i++ {
		if !g.peers.reserve(99) {
			t.Fatal("premature connection limit")
		}
	}
	if g.peers.reserve(99) {
		t.Fatal("connection limit not enforced")
	}
	for i := 0; i < 6; i++ {
		g.peers.release(99)
	}
}

// Exercise real ICE, DTLS and ordered SCTP with a temporary peer. No external
// STUN server, DNS lookup, public resource host or browser is needed.
func openTestPeer(t *testing.T, g *gateway, m *http.Cookie) *webrtc.PeerConnection {
	t.Helper()
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	return signalTestPeer(t, g, m, pc, "")
}

func signalTestPeer(t *testing.T, g *gateway, m *http.Cookie, pc *webrtc.PeerConnection, source string) *webrtc.PeerConnection {
	t.Helper()
	t.Cleanup(func() { _ = pc.Close() })
	ready, err := pc.CreateDataChannel("arena-ready", nil)
	if err != nil {
		t.Fatal(err)
	}
	opened := make(chan struct{})
	ready.OnOpen(func() { _ = ready.SendText("ok"); close(opened) })
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	done := webrtc.GatheringCompletePromise(pc)
	if err = pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(8 * time.Second):
		t.Fatal("timed out waiting for local ICE")
	}
	if !strings.Contains(pc.LocalDescription().SDP, "a=candidate:") {
		if source != "" {
			t.Fatal("no ICE candidate on virtual network")
		}
		t.Skip("no network interface for local ICE")
	}
	body, _ := json.Marshal(map[string]string{"sdp": pc.LocalDescription().SDP})
	w := callFrom(t, g, m, "POST", "/api/account/peer", string(body), 200, source)
	var answer webrtc.SessionDescription
	if json.Unmarshal(w.Body.Bytes(), &answer) != nil || answer.Type != webrtc.SDPTypeAnswer || strings.Contains(answer.SDP, " typ relay") {
		t.Fatal("invalid direct answer")
	}
	if err := pc.SetRemoteDescription(answer); err != nil {
		t.Fatal("peer rejected the answer")
	}
	select {
	case <-opened:
	case <-time.After(12 * time.Second):
		t.Fatal("direct peer failed to connect")
	}
	return pc
}

func checkTransfer(t *testing.T, pc *webrtc.PeerConnection, req resourceRequest, upload []byte, status int, want string) {
	t.Helper()
	ch, err := pc.CreateDataChannel("arena-file", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ch.Close()
	frames := make(chan webrtc.DataChannelMessage, 16)
	ch.OnMessage(func(msg webrtc.DataChannelMessage) { frames <- msg })
	encoded, _ := json.Marshal(req)
	ch.OnOpen(func() { _ = ch.SendText(string(encoded)) })
	timeout := time.After(8 * time.Second)
	started := false
	compressed := false
	var got bytes.Buffer
	for {
		select {
		case <-timeout:
			t.Fatalf("timeout %s", req.Path)
		case message := <-frames:
			if !message.IsString {
				if !started {
					t.Fatal("payload before approval")
				}
				got.Write(message.Data)
				continue
			}
			var reply resourceReply
			if json.Unmarshal(message.Data, &reply) != nil {
				t.Fatal("invalid control frame")
			}
			if reply.Status == 100 {
				if len(upload) == 0 {
					t.Fatal("unexpected upload")
				}
				for len(upload) > 0 {
					n := min(peerBlock, len(upload))
					if err := ch.Send(upload[:n]); err != nil {
						t.Fatal(err)
					}
					upload = upload[n:]
				}
				continue
			}
			if !started {
				if reply.Status != status {
					t.Fatalf("%s got %d, want %d", req.Path, reply.Status, status)
				}
				if status != 200 {
					return
				}
				started = true
				compressed = reply.Gzip
				continue
			}
			if compressed != req.Gzip {
				t.Fatal("compression not negotiated")
			}
			if compressed {
				if got.Len() >= len(want) {
					t.Fatal("compressible fixture did not shrink")
				}
				reader, err := gzip.NewReader(&got)
				if err != nil {
					t.Fatal(err)
				}
				plain, err := io.ReadAll(reader)
				if err != nil {
					t.Fatal(err)
				}
				_ = reader.Close()
				got.Reset()
				got.Write(plain)
			}
			hash := sha256.Sum256(got.Bytes())
			if got.String() != want || int64(got.Len()) != reply.Done || reply.SHA256 != hex.EncodeToString(hash[:]) {
				t.Fatalf("%s content or digest mismatch, got %d expected %d final %d", req.Path, got.Len(), len(want), reply.Done)
			}
			return
		}
	}
}

func TestDirectTransferWithLivePermissions(t *testing.T) {
	g, _ := setup(t)
	admin := signin(t, g, "login", adminBody)
	m := signin(t, g, "register", signup)
	revision := 1
	change := func(access string) {
		body := fmt.Sprintf(`{"access":%q,"disabled":false,"revision":%d}`, access, revision)
		call(t, g, admin, "PATCH", "/api/account/members/2", body, 204)
		revision++
	}
	change("view")
	pc := openTestPeer(t, g, m)
	file := resourceRequest{Path: "/api/library/resources/test/files/example.stl"}
	checkTransfer(t, pc, resourceRequest{Path: "/api/library/resources"}, nil, 200, "/api/v1/resources")
	checkTransfer(t, pc, resourceRequest{Path: "/previews"}, nil, 200, string(g.peers.previews))
	preview := resourceRequest{Path: "/device-previews/motor.glb", Gzip: true}
	checkTransfer(t, pc, preview, nil, 403, "")
	checkTransfer(t, pc, resourceRequest{Path: "/browser-index"}, nil, 403, "")
	checkTransfer(t, pc, file, nil, 403, "")
	checkTransfer(t, pc, resourceRequest{Path: "/api/account/members"}, nil, 404, "")
	change("download")
	if bytes.Contains(g.index, []byte("internal.stl")) || bytes.Contains(g.index, []byte("frontend/dist")) {
		t.Fatal("non-browser paths in index")
	}
	checkTransfer(t, pc, resourceRequest{Path: "/browser-index"}, nil, 200, string(g.index))
	hash := sha256.Sum256([]byte(cardGLB))
	if !bytes.Contains(g.index, []byte(preview.Path)) || !bytes.Contains(g.index, []byte(hex.EncodeToString(hash[:]))) || bytes.Contains(g.index, []byte("not-in-catalog")) {
		t.Fatal("invalid device preview index")
	}
	checkTransfer(t, pc, preview, nil, 403, "")
	checkTransfer(t, pc, file, nil, 200, "/api/v1/resources/test/files/example.stl")
	checkTransfer(t, pc, resourceRequest{Path: "/api/library/resources/test/files/example.glb", Gzip: true}, nil, 200, strings.Repeat("mesh", 64*1024))
	file.Offset = 1
	checkTransfer(t, pc, file, nil, 200, "api/v1/resources/test/files/example.stl")
	checkTransfer(t, pc, resourceRequest{Path: "/assets/robot.glb"}, nil, 200, "/assets/robot.glb")
	data := bytes.Repeat([]byte("example"), 7400)
	upload := resourceRequest{Path: "/api/v1/robot-models/upload/stl/mm", Upload: int64(len(data))}
	checkTransfer(t, pc, upload, nil, 403, "")
	engine := resourceRequest{Path: testWorkerURL, Gzip: true}
	checkTransfer(t, pc, engine, nil, 403, "")
	agentFile := resourceRequest{Path: testAgentURL, Gzip: true}
	checkTransfer(t, pc, agentFile, nil, 403, "")
	checkTransfer(t, pc, resourceRequest{Path: "/programs/index.json"}, nil, 403, "")
	change("workspace")
	checkTransfer(t, pc, agentFile, nil, 200, testAgentBinary)
	checkTransfer(t, pc, resourceRequest{Path: testInstallURL}, nil, 200, "installer")
	checkTransfer(t, pc, resourceRequest{Path: "/programs/index.json"}, nil, 403, "")
	checkTransfer(t, pc, resourceRequest{Path: "/programs/control-amd64-" + strings.Repeat("a", 64) + ".tar.gz"}, nil, 403, "")
	checkTransfer(t, pc, engine, nil, 200, testWorker)
	checkTransfer(t, pc, resourceRequest{Path: strings.Replace(testWorkerURL, strings.Repeat("a", 64), strings.Repeat("b", 64), 1)}, nil, 404, "")
	checkTransfer(t, pc, preview, nil, 200, cardGLB)
	checkTransfer(t, pc, upload, data, 200, string(data))
	sim := resourceRequest{Path: "/api/v1/experiments/obstacles/simulate", Simulation: json.RawMessage(`{"density":2,"seed":12}`)}
	checkTransfer(t, pc, sim, nil, 200, string(sim.Simulation))
	// Revocation while a long stream is running must stop bytes in flight as
	// well as prevent another stream opening on the same ICE connection.
	live, err := pc.CreateDataChannel("arena-file", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer live.Close()
	first, closed := make(chan bool, 1), make(chan struct{})
	live.OnOpen(func() { _ = live.SendText(`{"path":"/api/library/resources/test/files/live.glb"}`) })
	live.OnMessage(func(m webrtc.DataChannelMessage) {
		if !m.IsString {
			select {
			case first <- true:
			default:
			}
		}
	})
	live.OnClose(func() { close(closed) })
	select {
	case <-first:
	case <-time.After(4 * time.Second):
		t.Fatal("stream did not start")
	}
	change("view")
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("active download still open after revocation")
	}
	checkTransfer(t, pc, file, nil, 403, "")
	checkTransfer(t, pc, upload, nil, 403, "")
	checkTransfer(t, pc, engine, nil, 403, "")
	checkTransfer(t, pc, agentFile, nil, 403, "")
	call(t, g, m, "POST", "/api/account/logout", "", 204)
	call(t, g, m, "POST", "/api/account/peer", "{}", 401)
}
