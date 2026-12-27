package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/pion/datachannel"
	"github.com/pion/webrtc/v4"
)

// Each ordered DataChannel carries a single operation. No browser cookies,
// arbitrary origins, file system paths or upstream headers enter this protocol.
const (
	peerBlock = 16 * 1024
	maxUpload = 320 * 1024 * 1024
)

var (
	agentPath   = regexp.MustCompile(`^/agents/arena-agent-linux-(?:amd64|arm64)-[0-9a-f]{64}\.(?:bin|tar\.gz)$`)
	programPath = regexp.MustCompile(`^/programs/[a-z][a-z0-9-]{1,63}-(?:amd64|arm64|any)-[0-9a-f]{64}\.tar\.gz$`)
	uploadPath  = regexp.MustCompile(`^/api/v1/robot-models/upload/(?:stl/(?:mm|cm|m)|step/mm)$`)
	workAsset   = regexp.MustCompile(`^/assets/(?:robots|devices|fields?|scenes?|worlds?|models|uploads)/[A-Za-z0-9_./-]+\.(?:glb|stl|bin|json|webp|png|jpg|jpeg)$`)
)

type resourceRequest struct {
	Path       string          `json:"path"`
	Gzip       bool            `json:"gzip,omitempty"`
	Upload     int64           `json:"upload,omitempty"`
	Simulation json.RawMessage `json:"simulation,omitempty"`
	Offset     int64           `json:"offset,omitempty"`
}
type resourceRoute struct {
	access, endpoint, kind string
}
type resourceReply struct {
	Status int    `json:"status,omitempty"`
	Gzip   bool   `json:"gzip,omitempty"`
	Size   int64  `json:"size,omitempty"`
	Done   int64  `json:"done"`
	SHA256 string `json:"sha256,omitempty"`
}

func (g *gateway) routeResource(req resourceRequest) (resourceRoute, bool) {
	u, err := url.ParseRequestURI(req.Path)
	if err != nil || u.Host != "" || u.Scheme != "" || len(req.Path) > 4096 || path.Clean(u.Path) != u.Path || strings.ContainsAny(u.Path, "\\\x00\r\n") || req.Offset < 0 {
		return resourceRoute{}, false
	}
	p := u.Path
	if req.Upload != 0 || len(req.Simulation) > 0 {
		if req.Offset != 0 || u.RawQuery != "" {
			return resourceRoute{}, false
		}
		if uploadPath.MatchString(p) && req.Upload > 0 && req.Upload <= maxUpload && len(req.Simulation) == 0 {
			return resourceRoute{"workspace", g.peers.runtime + p, "upload"}, true
		}
		if p == "/api/v1/experiments/obstacles/simulate" && req.Upload == 0 && len(req.Simulation) > 0 && len(req.Simulation) <= 1024 {
			return resourceRoute{"workspace", g.peers.runtime + p, "simulation"}, true
		}
		return resourceRoute{}, false
	}
	switch {
	case (p == "/programs/index.json" || programPath.MatchString(p)) && req.Path == p && req.Offset == 0:
		return resourceRoute{"vehicle-programs", strings.TrimPrefix(p, "/"), "vehicle-program"}, true
	case (workerPath.MatchString(p) || agentPath.MatchString(p)) && req.Path == p && req.Offset == 0:
		return resourceRoute{"workspace", strings.TrimPrefix(p, "/"), "program"}, true
	case p == "/browser-index" && req.Offset == 0:
		return resourceRoute{"download", "", "index"}, true
	case g.devicePreviews[p] != nil && req.Offset == 0 && u.RawQuery == "":
		return resourceRoute{"workspace", p, "device-preview"}, true
	case p == "/previews" && req.Offset == 0:
		return resourceRoute{"view", "", "previews"}, true
	case libraryList.MatchString(p) || libraryFile.MatchString(p):
		access, kind := "download", "file"
		if libraryList.MatchString(p) {
			access, kind = "view", "list"
		} else if strings.HasSuffix(p, "/download") {
			kind = "zip"
		}
		if req.Offset != 0 && kind != "file" {
			return resourceRoute{}, false
		}
		u.Path = "/api/v1/" + strings.TrimPrefix(p, "/api/library/")
		u.RawPath = ""
		return resourceRoute{access, g.peers.store + u.RequestURI(), kind}, true
	case g.objects[p] != "":
		return resourceRoute{"download", g.peers.runtime + u.RequestURI(), "model"}, true
	case workAsset.MatchString(p) || p == "/experiments/obstacles-v2/view.json":
		return resourceRoute{"workspace", g.peers.runtime + u.RequestURI(), "work"}, true
	}
	return resourceRoute{}, false
}

// A browser may create several channels over one connection, but a single
// account cannot exhaust the file service by accumulating idle readers.
func (s *peerSession) attach(dc *webrtc.DataChannel) {
	dc.OnOpen(func() {
		ch, err := dc.DetachWithDeadline()
		if err != nil {
			_ = dc.Close()
			return
		}
		defer ch.Close()
		if dc.Label() == "arena-api" && dc.Ordered() {
			s.workspace(ch)
			return
		}
		if dc.Label() == "arena-ready" {
			readyChannel(ch, s.g.peers.selectedNetwork(dc.Transport().Transport().ICETransport()))
			return
		}
		if dc.Label() != "arena-file" || !dc.Ordered() {
			return
		}
		s.resource(ch)
	})
}

// Route labels are optional. Never serialize ICE addresses or interface names
// into the ready exchange, and always allow the browser's original ack.
func readyChannel(ch datachannel.ReadWriteCloserDeadliner, network peerNetwork) {
	var hint string
	switch network {
	case networkTailscale:
		hint = "tailscale"
	case networkLAN:
		hint = "lan"
	}
	if hint != "" {
		_ = ch.SetWriteDeadline(time.Now().Add(2 * time.Second))
		_, _ = ch.WriteDataChannel([]byte(hint), true)
	}
	_ = ch.SetReadDeadline(time.Now().Add(12 * time.Second))
	_, _, _ = ch.ReadDataChannel(make([]byte, 16))
}

// Both transports go through the same file route, permission checks, live
// revocation, compression, upload limits and final checksum.
func (s *peerSession) resource(ch datachannel.ReadWriteCloserDeadliner) {
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots; s.touch() }()
	default:
		_ = writeFrame(ch, resourceReply{Status: 429})
		return
	}
	_ = ch.SetReadDeadline(time.Now().Add(10 * time.Second))
	buffer := make([]byte, 8192)
	n, text, err := ch.ReadDataChannel(buffer)
	if err != nil || !text {
		return
	}
	var req resourceRequest
	dec := json.NewDecoder(bytes.NewReader(buffer[:n]))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF {
		_ = writeFrame(ch, resourceReply{Status: 400})
		return
	}
	if req.Upload > maxUpload {
		_ = writeFrame(ch, resourceReply{Status: 413})
		return
	}
	route, ok := s.g.routeResource(req)
	if !ok {
		_ = writeFrame(ch, resourceReply{Status: 404})
		return
	}
	ctx, cancel := context.WithTimeout(s.ctx, 2*time.Hour)
	defer cancel()
	if !s.authorized(ctx, route.access) {
		_ = writeFrame(ch, resourceReply{Status: 403})
		return
	}
	s.touch()
	go func() {
		tick := time.NewTicker(2 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				if !s.authorized(ctx, route.access) {
					cancel()
					return
				}
			}
		}
	}()
	// The peer closes its channel to cancel. Stop the upstream even while it
	// is waiting for its first byte (e.g. point cloud simulation).
	stop := context.AfterFunc(ctx, func() { _ = ch.SetReadDeadline(time.Now()); _ = ch.SetWriteDeadline(time.Now()) })
	defer stop()
	if route.kind != "upload" {
		_ = ch.SetReadDeadline(time.Time{})
		go func() { _, _, _ = ch.ReadDataChannel(make([]byte, 8)); cancel() }()
	}
	s.stream(ctx, ch, route, req)
}

func (s *peerSession) authorized(ctx context.Context, access string) bool {
	m, err := s.g.sessionByDigest(ctx, s.key)
	if access == "vehicle-programs" {
		return err == nil && m.Owner && m.allows("workspace")
	}
	return err == nil && m.allows(access)
}

func writeFrame(ch datachannel.ReadWriteCloserDeadliner, obj resourceReply) error {
	frame, err := json.Marshal(obj)
	if err != nil {
		return err
	}
	_ = ch.SetWriteDeadline(time.Now().Add(30 * time.Second))
	_, err = ch.WriteDataChannel(frame, true)
	return err
}

type uploadReader struct {
	ch      datachannel.ReadWriteCloserDeadliner
	left    int64
	buf     [peerBlock]byte
	pending []byte
}

func (u *uploadReader) Read(dst []byte) (int, error) {
	if len(u.pending) == 0 {
		if u.left == 0 {
			return 0, io.EOF
		}
		_ = u.ch.SetReadDeadline(time.Now().Add(30 * time.Second))
		n, text, err := u.ch.ReadDataChannel(u.buf[:])
		if err != nil {
			return 0, err
		}
		if text || n == 0 || int64(n) > u.left {
			return 0, errors.New("invalid upload size")
		}
		u.pending = u.buf[:n]
		u.left -= int64(n)
	}
	n := copy(dst, u.pending)
	u.pending = u.pending[n:]
	return n, nil
}

func (s *peerSession) stream(ctx context.Context, ch datachannel.ReadWriteCloserDeadliner, route resourceRoute, req resourceRequest) {
	p := s.g.peers
	if route.kind == "vehicle-program" {
		s.sendVehicleProgram(ctx, ch, route)
		return
	}
	if route.kind == "program" {
		file, err := s.g.web.Open(route.endpoint)
		if err != nil {
			_ = writeFrame(ch, resourceReply{Status: 404})
			return
		}
		defer file.Close()
		stat, err := file.Stat()
		if err != nil || !stat.Mode().IsRegular() || stat.Size() <= 0 || stat.Size() > 64<<20 {
			_ = writeFrame(ch, resourceReply{Status: 404})
			return
		}
		s.send(ctx, ch, file, stat.Size(), req.Gzip && !strings.HasSuffix(route.endpoint, ".tar.gz"))
		return
	}
	if route.kind == "index" {
		s.send(ctx, ch, bytes.NewReader(s.g.index), int64(len(s.g.index)), false)
		return
	}
	if route.kind == "device-preview" {
		data := s.g.devicePreviews[route.endpoint]
		s.send(ctx, ch, bytes.NewReader(data), int64(len(data)), req.Gzip)
		return
	}
	if route.kind == "previews" {
		s.send(ctx, ch, bytes.NewReader(p.previews), int64(len(p.previews)), false)
		return
	}
	method, ct := "GET", ""
	var body io.Reader
	switch route.kind {
	case "upload":
		// The CAD converter accepts at most 320 MiB. Stream directly to it and
		// bound the number of concurrent conversions on the appliance.
		select {
		case p.uploads <- struct{}{}:
			defer func() { <-p.uploads }()
		default:
			_ = writeFrame(ch, resourceReply{Status: 429})
			return
		}
		if writeFrame(ch, resourceReply{Status: 100}) != nil {
			return
		}
		method, ct = "POST", "application/octet-stream"
		body = &uploadReader{ch: ch, left: req.Upload}
	case "simulation":
		method, ct = "POST", "application/json"
		body = bytes.NewReader(req.Simulation)
	}
	upstream, err := http.NewRequestWithContext(ctx, method, route.endpoint, body)
	if err != nil {
		_ = writeFrame(ch, resourceReply{Status: 400})
		return
	}
	if ct != "" {
		upstream.Header.Set("Content-Type", ct)
	}
	if req.Upload > 0 {
		upstream.ContentLength = req.Upload
	}
	if req.Offset > 0 {
		upstream.Header.Set("Range", "bytes="+strconv.FormatInt(req.Offset, 10)+"-")
	}
	res, err := p.client.Do(upstream)
	if err != nil {
		_ = writeFrame(ch, resourceReply{Status: 502})
		return
	}
	defer res.Body.Close()
	if (res.StatusCode == 404 || strings.HasPrefix(res.Header.Get("Content-Type"), "text/html")) && route.kind == "model" {
		_ = res.Body.Close()
		key := s.g.objects[upstream.URL.Path]
		if key == "" {
			_ = writeFrame(ch, resourceReply{Status: 404})
			return
		}
		// This is a private host-to-store read. Client traffic always stays on
		// the same authenticated channel, even for optional files missing from the runtime.
		retry, err := http.NewRequestWithContext(ctx, "GET", p.store+"/objects/"+key, nil)
		if err != nil {
			return
		}
		retry.Header = upstream.Header
		res, err = p.client.Do(retry)
		if err != nil {
			_ = writeFrame(ch, resourceReply{Status: 502})
			return
		}
		defer res.Body.Close()
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		_ = writeFrame(ch, resourceReply{Status: res.StatusCode})
		return
	}
	if strings.HasPrefix(res.Header.Get("Content-Type"), "text/html") {
		_ = writeFrame(ch, resourceReply{Status: 404})
		return
	}
	if req.Offset > 0 && (res.StatusCode != 206 || !strings.HasPrefix(res.Header.Get("Content-Range"), "bytes "+strconv.FormatInt(req.Offset, 10)+"-")) {
		_ = writeFrame(ch, resourceReply{Status: 416})
		return
	}
	if !s.authorized(ctx, route.access) {
		_ = writeFrame(ch, resourceReply{Status: 403})
		return
	}
	compress := req.Gzip && req.Offset == 0 &&
		(res.ContentLength >= 128*1024 || res.ContentLength < 0) &&
		!strings.HasPrefix(res.Header.Get("Content-Type"), "image/")
	s.send(ctx, ch, res.Body, res.ContentLength, compress)
}

// Always compute the digest and size over the original uncompressed bytes.
// A Go HTTP reader can report an unexpected EOF for a truncated chunked ZIP.
// Only send the completion record after a clean EOF and a successful flush.
type frameWriter struct {
	ctx context.Context
	ch  datachannel.ReadWriteCloserDeadliner
}

func (w frameWriter) Write(data []byte) (int, error) {
	total := 0
	for len(data) > 0 {
		if err := w.ctx.Err(); err != nil {
			return total, err
		}
		n := min(len(data), peerBlock)
		_ = w.ch.SetWriteDeadline(time.Now().Add(30 * time.Second))
		count, err := w.ch.WriteDataChannel(data[:n], false)
		if err != nil {
			return total, err
		}
		total += count
		if count != n {
			return total, io.ErrShortWrite
		}
		data = data[n:]
	}
	return total, nil
}
func (s *peerSession) send(ctx context.Context, ch datachannel.ReadWriteCloserDeadliner, body io.Reader, size int64, compressed bool) {
	// Share the same compression budget across models and engine modules.
	if compressed {
		select {
		case s.g.peers.compression <- struct{}{}:
			defer func() { <-s.g.peers.compression }()
		default:
			compressed = false
		}
	}
	if writeFrame(ch, resourceReply{Status: 200, Size: size, Gzip: compressed}) != nil {
		return
	}
	hash := sha256.New()
	destination := bufio.NewWriterSize(frameWriter{ctx, ch}, peerBlock)
	var out io.Writer = destination
	var encoder *gzip.Writer
	if compressed {
		encoder, _ = gzip.NewWriterLevel(destination, gzip.BestSpeed)
		out = encoder
	}
	total, err := io.CopyBuffer(io.MultiWriter(hash, out), body, make([]byte, 32*1024))
	if err != nil || ctx.Err() != nil || size >= 0 && total != size {
		return
	}
	if compressed && encoder.Close() != nil {
		return
	}
	if destination.Flush() != nil || ctx.Err() != nil {
		return
	}
	_ = writeFrame(ch, resourceReply{Done: total, SHA256: hex.EncodeToString(hash.Sum(nil))})
}
