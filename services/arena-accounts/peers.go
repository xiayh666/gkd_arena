package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/logging"
	"github.com/pion/webrtc/v4"
)

// Direct WebRTC connections use HTTPS for SDP only. The same appliance
// terminates the optional authenticated site transport.
type peerService struct {
	siteCount                       int
	siteConnections                 map[int64]int
	mux                             ice.TCPMux
	tailscale                       bool
	api                             *webrtc.API
	hostSettings                    webrtc.SettingEngine
	allowInterface                  func(string) bool
	interfaces                      func() []peerInterface
	stun, runtime, store, previewID string
	previews                        []byte
	client                          *http.Client
	ctx                             context.Context
	cancel                          context.CancelFunc
	mu                              sync.Mutex
	uploads, compression            chan struct{}
	connections                     map[int64]int
	count                           int
}

func validPrivateOrigin(raw string) bool {
	target, err := url.Parse(raw)
	return err == nil && target.Host != "" && (target.Scheme == "http" || target.Scheme == "https") && target.User == nil && target.RawQuery == "" && !target.ForceQuery && target.Fragment == "" && (target.Path == "" || target.Path == "/")
}

func localOnlyInterface(name string) bool {
	for _, prefix := range []string{"br-", "veth", "docker", "lo", "virbr", "podman"} {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

// Keep the required primary interface separate from optional networks.
// Pion offers matching interfaces that are up at connection time, so a
// late-starting VPN never blocks startup or ordinary LAN connectivity.
func (cfg options) peerInterfaceFilter() (func(string) bool, error) {
	extra := make(map[string]bool)
	if cfg.iceInterfaces != "" {
		valid := regexp.MustCompile(`^[A-Za-z0-9_.-]{1,15}$`)
		for name := range strings.SplitSeq(cfg.iceInterfaces, ",") {
			if !valid.MatchString(name) || name == "." || name == ".." || localOnlyInterface(name) {
				return nil, errors.New("invalid optional peer interface")
			}
			extra[name] = true
		}
	}
	if cfg.tailscale {
		extra["tailscale0"] = true
	}
	primary := cfg.iceInterface
	return func(name string) bool {
		if extra[name] {
			return true
		}
		if primary != "" {
			return name == primary
		}
		return !localOnlyInterface(name) && !strings.HasPrefix(name, "tailscale") &&
			!strings.HasPrefix(name, "tun") && !strings.HasPrefix(name, "wg")
	}, nil
}

type peerNetwork uint8

const (
	networkUnknown peerNetwork = iota
	networkTailscale
	networkLAN
)

type peerInterface struct {
	name     string
	addrs    []net.Addr
	physical bool
}

// Only the appliance's real, active Ethernet/Wi-Fi devices qualify for a
// LAN hint. The ICE filter may also admit explicitly configured VPNs. A
// missing Linux device link leaves those paths unclassified.
func peerInterfaces() []peerInterface {
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var result []peerInterface
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			return nil
		}
		result = append(result, peerInterface{name: iface.Name, addrs: addrs, physical: physicalInterface(iface, "/sys/class/net")})
	}
	return result
}

func physicalInterface(iface net.Interface, sysfs string) bool {
	const active = net.FlagUp | net.FlagRunning | net.FlagBroadcast
	if iface.Flags&active != active || iface.Flags&(net.FlagPointToPoint|net.FlagLoopback) != 0 ||
		localOnlyInterface(iface.Name) || strings.HasPrefix(iface.Name, "tailscale") ||
		strings.HasPrefix(iface.Name, "tun") || strings.HasPrefix(iface.Name, "wg") {
		return false
	}
	info, err := os.Stat(filepath.Join(sysfs, iface.Name, "device"))
	return err == nil && info.IsDir()
}

// The fast round is useful only when ordinary discovery would contact STUN.
// Recheck at negotiation time: a cable or Wi-Fi interface may have changed
// since the browser received its session. Preserve every eligible adapter.
func (p *peerService) hostInterfaces() map[string]bool {
	if p.stun == "" {
		return nil
	}
	names := make(map[string]bool)
	for _, iface := range p.interfaces() {
		if !iface.physical || !p.allowInterface(iface.name) {
			continue
		}
		for _, addr := range iface.addrs {
			if subnet, ok := addr.(*net.IPNet); ok && subnet.IP.IsGlobalUnicast() {
				names[iface.name] = true
				break
			}
		}
	}
	return names
}

// Take the snapshot for each ready channel. ICE can switch pairs while the
// OS is enumerating interfaces. Suppress stale hints without delaying files.
func (p *peerService) selectedNetwork(transport *webrtc.ICETransport) peerNetwork {
	network := p.networkSnapshot(transport.GetSelectedCandidatePair, p.interfaces)
	switch transport.State() {
	case webrtc.ICETransportStateConnected, webrtc.ICETransportStateCompleted:
		return network
	default:
		return networkUnknown
	}
}

func (p *peerService) networkSnapshot(getPair func() (*webrtc.ICECandidatePair, error), interfaces func() []peerInterface) peerNetwork {
	pair, err := getPair()
	if err != nil || pair == nil || pair.Local == nil || pair.Remote == nil {
		return networkUnknown
	}
	network := p.pairNetwork(pair.Local, pair.Remote, interfaces())
	if network == networkUnknown {
		return networkUnknown
	}
	current, err := getPair()
	if err != nil || current == nil || current.Local == nil || current.Remote == nil ||
		!sameEndpoint(pair.Local, current.Local) || !sameEndpoint(pair.Remote, current.Remote) {
		return networkUnknown
	}
	return network
}

func sameEndpoint(a, b *webrtc.ICECandidate) bool {
	return a.Address == b.Address && a.Port == b.Port && a.Protocol == b.Protocol &&
		a.Typ == b.Typ && a.RelatedAddress == b.RelatedAddress && a.RelatedPort == b.RelatedPort
}

func (p *peerService) pairNetwork(local, remote *webrtc.ICECandidate, interfaces []peerInterface) peerNetwork {
	owner := -1
	for i, iface := range interfaces {
		if selectedInterfaceAddress(local.Address, iface.addrs) {
			if owner >= 0 {
				return networkUnknown
			}
			owner = i
		}
	}
	if owner < 0 {
		return networkUnknown
	}
	if interfaces[owner].name == "tailscale0" {
		if p.tailscale {
			return networkTailscale
		}
		return networkUnknown
	}
	// dataOffer omits browser host candidates. On a LAN Pion learns the
	// source of the incoming connectivity check as a peer-reflexive address.
	// Mapped, relayed and unresolved endpoints give no on-link evidence.
	if !interfaces[owner].physical || local.Typ != webrtc.ICECandidateTypeHost ||
		(remote.Typ != webrtc.ICECandidateTypeHost && remote.Typ != webrtc.ICECandidateTypePrflx) ||
		local.RelatedAddress != "" || remote.RelatedAddress != "" || local.RelatedPort != 0 || remote.RelatedPort != 0 ||
		local.Protocol != remote.Protocol || (local.Protocol != webrtc.ICEProtocolUDP && local.Protocol != webrtc.ICEProtocolTCP) {
		return networkUnknown
	}
	from, to := net.ParseIP(local.Address), net.ParseIP(remote.Address)
	if !from.IsGlobalUnicast() || !to.IsGlobalUnicast() || from.Equal(to) {
		return networkUnknown
	}
	network := networkUnknown
	for i, iface := range interfaces {
		for _, addr := range iface.addrs {
			subnet, ok := addr.(*net.IPNet)
			if !ok {
				continue
			}
			if subnet.IP.Equal(to) || (i != owner && subnet.Contains(to)) {
				return networkUnknown
			}
			if i == owner && subnet.IP.Equal(from) && sameLAN(subnet, to) {
				network = networkLAN
			}
		}
	}
	return network
}

func sameLAN(subnet *net.IPNet, remote net.IP) bool {
	ones, bits := subnet.Mask.Size()
	if !subnet.Contains(remote) {
		return false
	}
	if bits == 128 {
		// Global IPv6 on a campus LAN is as common as ULA. A routed
		// allocation such as /48 alone cannot establish a shared link.
		return ones >= 64 && ones <= 126 && subnet.IP.To4() == nil && remote.To4() == nil &&
			(subnet.IP.IsPrivate() || subnet.IP.To16()[0]&0xe0 == 0x20)
	}
	if bits != 32 || ones < 8 || ones > 30 || !subnet.IP.IsPrivate() || !remote.IsPrivate() {
		return false
	}
	network := subnet.IP.Mask(subnet.Mask)
	broadcast := make(net.IP, net.IPv4len)
	for i := range broadcast {
		broadcast[i] = network[i] | ^subnet.Mask[i]
	}
	return network.IsPrivate() && broadcast.IsPrivate() &&
		!remote.Equal(network) && !remote.Equal(broadcast) && !subnet.IP.Equal(network) && !subnet.IP.Equal(broadcast)
}

func selectedInterfaceAddress(selected string, addrs []net.Addr) bool {
	ip := net.ParseIP(selected)
	if ip == nil {
		return false
	}
	for _, addr := range addrs {
		if network, ok := addr.(*net.IPNet); ok && network.IP.Equal(ip) {
			return true
		}
	}
	return false
}

func newPeerService(cfg options) (*peerService, error) {
	if !validPrivateOrigin(cfg.upstream) || !validPrivateOrigin(cfg.library) {
		return nil, errors.New("invalid private service origin")
	}
	if cfg.stun != "" && !regexp.MustCompile(`^stun:[A-Za-z0-9.-]+:[0-9]{1,5}$`).MatchString(cfg.stun) {
		return nil, errors.New("only STUN discovery is supported")
	}
	if cfg.iceInterface != "" {
		if _, err := net.InterfaceByName(cfg.iceInterface); err != nil {
			return nil, errors.New("unknown peer interface")
		}
	}
	allowInterface, err := cfg.peerInterfaceFilter()
	if err != nil {
		return nil, err
	}
	se := webrtc.SettingEngine{}
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4, webrtc.NetworkTypeUDP6})
	se.SetInterfaceFilter(allowInterface)
	se.SetIPFilter(func(ip net.IP) bool { return ip.IsGlobalUnicast() })
	se.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	se.SetSTUNGatherTimeout(2 * time.Second)
	se.SetICETimeouts(8*time.Second, 15*time.Second, 2*time.Second)
	se.SetSCTPMaxReceiveBufferSize(2 * 1024 * 1024)
	se.SetSCTPMaxMessageSize(65536)
	se.DetachDataChannels()
	se.EnableDataChannelBlockWrite(true)
	se.LoggerFactory = &logging.DefaultLoggerFactory{Writer: io.Discard}
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = nil
	tr.ResponseHeaderTimeout = 180 * time.Second
	tr.DisableCompression = true
	p := &peerService{
		tailscale:      allowInterface("tailscale0"),
		allowInterface: allowInterface, interfaces: peerInterfaces,
		runtime: strings.TrimSuffix(cfg.upstream, "/"), store: strings.TrimSuffix(cfg.library, "/"), stun: cfg.stun,
		client:          &http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		siteConnections: make(map[int64]int), connections: make(map[int64]int), uploads: make(chan struct{}, 1), compression: make(chan struct{}, 4),
	}
	if cfg.previews != "" {
		files, err := os.ReadDir(cfg.previews)
		if err != nil {
			return nil, err
		}
		icons := map[string]string{}
		for _, f := range files {
			if !f.Type().IsRegular() || filepath.Ext(f.Name()) != ".webp" {
				continue
			}
			buf, err := os.ReadFile(filepath.Join(cfg.previews, f.Name()))
			if err != nil || len(buf) > 128*1024 || len(buf) < 12 || string(buf[:4]) != "RIFF" || string(buf[8:12]) != "WEBP" {
				return nil, errors.New("invalid preview file")
			}
			icons[f.Name()] = base64.StdEncoding.EncodeToString(buf)
		}
		if len(icons) == 0 {
			return nil, errors.New("empty preview directory")
		}
		p.previews, err = json.Marshal(icons)
		if err != nil || len(p.previews) > 2*1024*1024 {
			return nil, errors.New("invalid preview bundle")
		}
		sum := sha256.Sum256(p.previews)
		p.previewID = hex.EncodeToString(sum[:])
	}
	// A direct ICE-TCP candidate also works on networks which restrict UDP.
	if cfg.peerTCP != "" {
		endpoint, err := net.ResolveTCPAddr("tcp4", cfg.peerTCP)
		if err != nil || endpoint.IP == nil || !endpoint.IP.IsPrivate() || endpoint.IP.IsLoopback() {
			return nil, errors.New("peer-tcp requires the appliance LAN address")
		}
		listener, err := net.ListenTCP("tcp4", endpoint)
		if err != nil {
			return nil, errors.New("cannot bind peer-tcp listener")
		}
		p.mux = ice.NewTCPMuxDefault(ice.TCPMuxParams{
			Listener: listener, ReadBufferSize: 16, WriteBufferSize: 1024 * 1024,
			FirstStunBindTimeout: 4 * time.Second, AliveDurationForConnFromStun: 6 * time.Second,
			Logger: se.LoggerFactory.NewLogger("ice-tcp"),
		})
		se.SetICETCPMux(p.mux)
		se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4, webrtc.NetworkTypeUDP6, webrtc.NetworkTypeTCP4})
	}
	p.hostSettings = se
	p.api = webrtc.NewAPI(webrtc.WithSettingEngine(se))
	p.ctx, p.cancel = context.WithCancel(context.Background())
	return p, nil
}
func (p *peerService) close() {
	p.cancel()
	p.client.CloseIdleConnections()
	if p.mux != nil {
		_ = p.mux.Close()
	}
}

func (p *peerService) reserve(id int64) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.count >= 24 || p.connections[id] >= 6 {
		return false
	}
	p.connections[id]++
	p.count++
	return true
}
func (p *peerService) release(id int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.connections[id]--
	p.count--
	if p.connections[id] == 0 {
		delete(p.connections, id)
	}
}

// Accept a single browser data transport. A browser on the LAN can initiate
// connectivity checks itself. For remote NAT traversal only keep the public
// UDP candidate matching the trusted ingress address. Never dial client-supplied
// private network addresses, mDNS names, TCP candidates or relays.
func dataOffer(raw, source string) (string, bool) {
	var lines []string
	count, allowed := 0, 0
	ip := net.ParseIP(source)
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		if strings.ContainsAny(line, "\x00\r") {
			return "", false
		}
		if strings.HasPrefix(line, "m=") {
			count++
			if !strings.HasPrefix(line, "m=application ") || !strings.Contains(line, "UDP/DTLS/SCTP webrtc-datachannel") {
				return "", false
			}
		}
		if strings.HasPrefix(line, "a=candidate:") {
			f := strings.Fields(line)
			if ip == nil || ip.IsPrivate() || !ip.IsGlobalUnicast() || len(f) < 8 || !strings.EqualFold(f[2], "udp") || !ip.Equal(net.ParseIP(f[4])) || f[6] != "typ" || f[7] != "srflx" || allowed >= 2 {
				continue
			}
			allowed++
		}
		if line != "" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "\r\n") + "\r\n", count == 1
}

// No STUN, TURN or optional overlay in the first round. Use a private copy
// of the settings so the concurrent full negotiations keep their filters.
func (p *peerService) newConnection(hostOnly bool) (*webrtc.PeerConnection, error) {
	if hostOnly {
		names := p.hostInterfaces()
		if len(names) == 0 {
			return nil, errors.New("no physical peer interface")
		}
		se := p.hostSettings
		se.SetInterfaceFilter(func(name string) bool { return names[name] })
		api := webrtc.NewAPI(webrtc.WithSettingEngine(se))
		return api.NewPeerConnection(webrtc.Configuration{})
	}
	conf := webrtc.Configuration{}
	if p.stun != "" {
		conf.ICEServers = []webrtc.ICEServer{{URLs: []string{p.stun}}}
	}
	return p.api.NewPeerConnection(conf)
}

func (g *gateway) connectPeer(w http.ResponseWriter, r *http.Request) {
	m, err := g.session(r)
	if err != nil {
		unavailable(w)
		return
	}
	if m.ID == 0 {
		unauthorized(w)
		return
	}
	if !m.allows("view") {
		denied(w)
		return
	}
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if media != "application/json" {
		bad(w)
		return
	}
	var req struct {
		SDP      string `json:"sdp"`
		HostOnly bool   `json:"hostOnly"`
	}
	rd := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768))
	rd.DisallowUnknownFields()
	if rd.Decode(&req) != nil || rd.Decode(new(any)) != io.EOF {
		bad(w)
		return
	}
	source := r.Header.Get("CF-Connecting-IP")
	if req.HostOnly {
		// Discard even a matching public candidate. Only the browser
		// initiates checks towards the appliance's host addresses.
		source = ""
	}
	offer, ok := dataOffer(req.SDP, source)
	if !ok {
		bad(w)
		return
	}
	p := g.peers
	if !p.reserve(m.ID) {
		problem(w, 429, "直连数已达上限，请关闭多余的页面后重试")
		return
	}
	pc, err := p.newConnection(req.HostOnly)
	if err != nil {
		p.release(m.ID)
		unavailable(w)
		return
	}
	ctx, cancel := context.WithCancel(p.ctx)
	s := &peerSession{ctx: ctx, g: g, key: digest(r), slots: make(chan struct{}, 8)}
	s.touch()
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateClosed, webrtc.PeerConnectionStateFailed:
			cancel()
		case webrtc.PeerConnectionStateConnected:
			s.touch()
		}
	})
	pc.OnDataChannel(s.attach)
	go func() {
		defer p.release(m.ID)
		defer pc.Close()
		defer cancel()
		started := time.Now()
		connectTimeout := 30 * time.Second
		if req.HostOnly {
			connectTimeout = 8 * time.Second
		}
		tick := time.NewTicker(4 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				if time.Since(started) >= connectTimeout && pc.ConnectionState() != webrtc.PeerConnectionStateConnected {
					return
				}
				if time.Since(time.Unix(s.last.Load(), 0)) > 3*time.Minute && len(s.slots) == 0 {
					return
				}
				member, err := g.sessionByDigest(ctx, s.key)
				if err != nil || !member.allows("view") {
					return
				}
			}
		}
	}()
	success := false
	defer func() {
		if !success {
			cancel()
		}
	}()
	if pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: offer}) != nil {
		bad(w)
		return
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		bad(w)
		return
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if pc.SetLocalDescription(answer) != nil {
		bad(w)
		return
	}
	if !waitForPeerCandidates(r.Context(), ctx, gathered) {
		if r.Context().Err() == nil {
			unavailable(w)
		}
		return
	}
	local := pc.LocalDescription()
	if local == nil || !strings.Contains(local.SDP, "a=candidate:") {
		problem(w, 503, "一体机没有可用的直连网络")
		return
	}
	success = true
	jsonResponse(w, 200, map[string]string{"type": "answer", "sdp": local.SDP})
}

// This protocol sends a single answer. A first STUN result says nothing
// about pending IPv6, TCP or other interfaces. Use Pion's completion signal
// even on LAN-only hosts, with the original upper bound for stalled gathers.
func waitForPeerCandidates(request, session context.Context, gathered <-chan struct{}) bool {
	select {
	case <-gathered:
	case <-time.After(4 * time.Second):
	case <-request.Done():
	case <-session.Done():
	}
	// A cancellation can coincide with completion or the deadline.
	return request.Err() == nil && session.Err() == nil
}

type peerSession struct {
	g       *gateway
	ctx     context.Context
	key     []byte
	last    atomic.Int64
	slots   chan struct{}
	apiBusy atomic.Bool
}

func (s *peerSession) touch() { s.last.Store(time.Now().Unix()) }
