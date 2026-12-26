package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/pion/datachannel"
)

// This is the JSON contract of the private runtime. Do not expose its file
// handlers, host installer or any arbitrary upstream address. Binary requests
// (CAD, experiments, previews, downloads) have their own single-use channel.
// The public workspace edits shared documents. Browser workers own the
// simulation, its programs, navigation, virtual CAN and controller leases.
var workspaceRoutes = map[string]*regexp.Regexp{
	"GET":    regexp.MustCompile(`^/api/v1/(?:health|catalog|directory|device-models|device-protocols|robot-models|project|projects/[^/]+(?:/scenes/[^/]+)?|project/scenes/[^/]+|device-models/[^/]+/details|robots/[^/]+/usage|definitions/[^/]+/(?:variants(?:/[^/]+/programs)?|programs))$`),
	"POST":   regexp.MustCompile(`^/api/v1/(?:robots|device-models/restore-builtins|(?:project|projects/[^/]+)/scenes/[^/]+/validate)$`),
	"PUT":    regexp.MustCompile(`^/api/v1/(?:device-models/[^/]+|definitions/[^/]+/(?:variants/[^/]+(?:/programs)?|programs)|(?:project|projects/[^/]+)/scenes/[^/]+)$`),
	"DELETE": regexp.MustCompile(`^/api/v1/(?:device-models/[^/]+|robots/[^/]+|definitions/[^/]+/variants/[^/]+)$`),
}

const (
	maxDocument = 2 * 1024 * 1024
	maxResult   = 16 * 1024 * 1024
	rpcHeader   = 7
)

type workspaceRequest struct {
	ID     uint32 `json:"id"`
	Cancel uint32 `json:"cancel,omitempty"`
	Method string `json:"method"`
	Path   string `json:"path"`
	Length int    `json:"length,omitempty"`
}

func (r workspaceRequest) valid() bool {
	routes, ok := workspaceRoutes[r.Method]
	if !ok || r.ID == 0 || r.Cancel != 0 || r.Length < 0 || r.Length > maxDocument || len(r.Path) > 4096 || r.Method == "GET" && r.Length != 0 {
		return false
	}
	u, err := url.ParseRequestURI(r.Path)
	return err == nil && u.Host == "" && u.Scheme == "" && u.RawQuery == "" && !u.ForceQuery && path.Clean(u.Path) == u.Path &&
		!strings.ContainsAny(u.Path, "\\\x00\r\n?#") && !strings.Contains(strings.ToLower(u.RawPath), "%2f") && routes.MatchString(u.Path)
}

// Control and polling share a persistent ordered channel. A request is a
// JSON header followed by zero or more binary body frames. Each response
// frame has a request number, HTTP status and final flag, all big endian.
// IDs correlate replies only. Timed-out writes are never repeated.
func (s *peerSession) workspace(ch datachannel.ReadWriteCloserDeadliner) {
	if !s.apiBusy.CompareAndSwap(false, true) {
		return
	}
	defer s.apiBusy.Store(false)
	ctx, stop := context.WithCancel(s.ctx)
	var mu, write sync.Mutex
	active := map[uint32]context.CancelFunc{}
	var worker sync.WaitGroup
	defer func() {
		stop()
		_ = ch.SetWriteDeadline(time.Now())
		worker.Wait()
	}()
	send := func(id uint32, status int, body []byte) error {
		buf := make([]byte, min(len(body)+rpcHeader, peerBlock))
		binary.BigEndian.PutUint32(buf[:4], id)
		binary.BigEndian.PutUint16(buf[4:6], uint16(status))
		for {
			n := copy(buf[rpcHeader:], body)
			body = body[n:]
			if len(body) == 0 {
				buf[6] = 1
			}
			write.Lock()
			if ctx.Err() != nil {
				write.Unlock()
				return ctx.Err()
			}
			_ = ch.SetWriteDeadline(time.Now().Add(10 * time.Second))
			_, err := ch.WriteDataChannel(buf[:rpcHeader+n], false)
			write.Unlock()
			if err != nil || len(body) == 0 {
				return err
			}
		}
	}
	buffer := make([]byte, peerBlock)
	for {
		_ = ch.SetReadDeadline(time.Time{})
		n, text, err := ch.ReadDataChannel(buffer)
		if err != nil || !text {
			return
		}
		var req workspaceRequest
		if json.Unmarshal(buffer[:n], &req) != nil {
			return
		}
		if req.Cancel != 0 {
			mu.Lock()
			if cancel, ok := active[req.Cancel]; ok {
				cancel()
			}
			mu.Unlock()
			continue
		}
		if !req.valid() {
			return
		}
		s.touch()
		mu.Lock()
		_, exists := active[req.ID]
		busy := len(active) >= 12
		mu.Unlock()
		if exists || busy {
			return
		}
		data := make([]byte, req.Length)
		if len(data) > 0 {
			_ = ch.SetReadDeadline(time.Now().Add(10 * time.Second))
			if _, err := io.ReadFull(&uploadReader{ch: ch, left: int64(len(data))}, data); err != nil || !json.Valid(data) {
				return
			}
		}
		timeout := 15 * time.Second
		if strings.Contains(req.Path, "/remotes/") {
			timeout = time.Second
		}
		request, cancel := context.WithTimeout(ctx, timeout)
		mu.Lock()
		active[req.ID] = cancel
		mu.Unlock()
		worker.Add(1)
		go func() {
			defer worker.Done()
			defer func() {
				cancel()
				mu.Lock()
				delete(active, req.ID)
				mu.Unlock()
			}()
			status, reply := s.invoke(request, req, data)
			if request.Err() == context.Canceled {
				return
			}
			if send(req.ID, status, reply) != nil {
				stop()
				_ = ch.SetReadDeadline(time.Now())
			}
		}()
	}
}

func (s *peerSession) invoke(ctx context.Context, req workspaceRequest, data []byte) (int, []byte) {
	if !s.authorized(ctx, "workspace") {
		return 403, []byte(`{"message":"登录已过期或没有工作空间权限"}`)
	}
	service := s.g.peers
	call, err := http.NewRequestWithContext(ctx, req.Method, service.runtime+req.Path, bytes.NewReader(data))
	if err != nil {
		return 400, nil
	}
	if len(data) > 0 {
		call.Header.Set("Content-Type", "application/json")
	}
	call.Header.Set("Accept", "application/json")
	res, err := service.client.Do(call)
	if err != nil {
		return 502, []byte(`{"message":"工作空间服务暂时不可用"}`)
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 && res.StatusCode < 400 || res.ContentLength > maxResult {
		return 502, nil
	}
	result, err := io.ReadAll(io.LimitReader(res.Body, maxResult+1))
	if err != nil || len(result) > maxResult || len(result) > 0 && !json.Valid(result) {
		return 502, []byte(`{"message":"工作空间数据格式无效"}`)
	}
	if !s.authorized(ctx, "workspace") {
		return 403, nil
	}
	return res.StatusCode, result
}
