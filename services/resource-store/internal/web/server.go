// Package web provides a read-only HTTP service over a content-addressed store.
package web

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/rand"
	"embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync/atomic"
	"time"

	"resource-store/internal/catalog"
	"resource-store/internal/store"
)

//go:embed static/*
var ui embed.FS

//go:embed openapi.json
var openAPI []byte

type Server struct {
	disk           *store.Store
	reader         store.Reader
	library        atomic.Pointer[store.Library]
	index          atomic.Pointer[resourceIndex]
	AllowedOrigins []string
	reloadFailed   atomic.Bool
	transfers      chan struct{}
	served         atomic.Int64
	bytes          atomic.Int64
	started        time.Time
}

func New(disk *store.Store, limit int) *Server {
	return &Server{disk: disk, reader: store.Reader{Store: disk}, transfers: make(chan struct{}, limit), started: time.Now().UTC()}
}

func (s *Server) Reload() error {
	lib, err := s.disk.Load()
	if err == nil && lib.Current == nil && s.library.Load() != nil && s.library.Load().Current != nil {
		err = fmt.Errorf("活动清单丢失")
	}
	if err == nil && lib.Current != nil {
		// Check every reference before switching. Full digests are checked on
		// publish and on first access, not on every startup of a large volume.
		for id, size := range lib.Current.Objects {
			f, _, e := s.disk.Object(id, size)
			if e != nil {
				err = e
				break
			}
			f.Close()
		}
	}
	if err != nil {
		s.reloadFailed.Store(true)
		return err
	}
	s.library.Store(lib)
	s.reloadFailed.Store(false)
	return nil
}

func (s *Server) Watch(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	var last os.FileInfo
	loaded := false
	for {
		info, err := s.disk.ActiveInfo()
		changed := (info == nil) != (last == nil) || info != nil && last != nil && (!os.SameFile(info, last) || !info.ModTime().Equal(last.ModTime()) || info.Size() != last.Size())
		if err != nil || !loaded || changed || s.reloadFailed.Load() {
			failed := s.reloadFailed.Load()
			if err == nil {
				err = s.Reload()
			}
			if err != nil {
				if !failed {
					log.Printf("无法加载清单，保留上一次有效版本: %v", err)
				}
				s.reloadFailed.Store(true)
			} else {
				last = info
				loaded = true
				if c := s.library.Load().Current; c != nil {
					log.Printf("已加载清单 %s，%d 个包", c.ID, len(c.Packages))
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.reader.RetryFailures()
		}
	}
}

func sendJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

type revision struct {
	ID        string    `json:"id"`
	Published time.Time `json:"published"`
	Packages  int       `json:"packages"`
}
type status struct {
	State       string      `json:"state"`
	Current     string      `json:"current"`
	Started     time.Time   `json:"started"`
	Revisions   []revision  `json:"revisions"`
	Objects     int         `json:"objects"`
	Unavailable int         `json:"unavailable"`
	Bytes       int64       `json:"bytes"`
	Disk        store.Space `json:"disk"`
	Active      int         `json:"active"`
	Limit       int         `json:"limit"`
	Downloads   int64       `json:"downloads"`
	Sent        int64       `json:"sent"`
}

func (s *Server) status(lib *store.Library) status {
	disk, err := s.disk.Space()
	out := status{State: "empty", Started: s.started, Disk: disk, Revisions: []revision{}, Active: len(s.transfers), Limit: cap(s.transfers), Downloads: s.served.Load(), Sent: s.bytes.Load()}
	if lib != nil {
		out.Objects = len(lib.Objects)
		out.Bytes = lib.Bytes
		if lib.Current != nil {
			out.Current = lib.Current.ID
			out.State = "ready"
		}
		for id, r := range lib.Revisions {
			out.Revisions = append(out.Revisions, revision{id, r.Published, len(r.Snapshot.Packages)})
		}
		sort.Slice(out.Revisions, func(i, j int) bool {
			a, b := out.Revisions[i], out.Revisions[j]
			if a.Published.Equal(b.Published) {
				return a.ID < b.ID
			}
			return a.Published.After(b.Published)
		})
	}
	out.Unavailable = s.reader.FailureCount()
	if err != nil || s.reloadFailed.Load() || out.Unavailable > 0 {
		out.State = "degraded"
	}
	return out
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Cache-Control", "no-store")
	if strings.HasPrefix(r.URL.Path, "/api/v1/") {
		h.Add("Vary", "Origin")
		for _, allowed := range s.AllowedOrigins {
			if origin := r.Header.Get("Origin"); origin != "" && origin == strings.TrimSpace(allowed) && origin != "null" {
				h.Set("Access-Control-Allow-Origin", origin)
				h.Set("Access-Control-Expose-Headers", "Content-Disposition, Content-Range, ETag, Retry-After")
				if r.Method == http.MethodOptions {
					h.Set("Access-Control-Allow-Methods", "GET, HEAD")
					h.Set("Access-Control-Allow-Headers", "Range, If-None-Match")
					h.Set("Access-Control-Max-Age", "600")
					w.WriteHeader(http.StatusNoContent)
					return
				}
				break
			}
		}
	}
	if r.Method != "GET" && r.Method != "HEAD" {
		h.Set("Allow", "GET, HEAD")
		http.Error(w, "read only", 405)
		return
	}
	lib := s.library.Load()
	path := r.URL.Path
	switch path {
	case "/", "/app.js", "/style.css", "/logo.svg", "/viewer.js", "/three.js":
		if path == "/" {
			path = "/index.html"
		}
		data, err := ui.ReadFile("static" + path)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		if path == "/index.html" {
			// Only the style sheets created by this page's Emotion cache need a nonce.
			var b [18]byte
			rand.Read(b[:])
			nonce := base64.StdEncoding.EncodeToString(b[:])
			data = bytes.ReplaceAll(data, []byte("__STORE_NONCE__"), []byte(nonce))
			h.Set("Content-Security-Policy", h.Get("Content-Security-Policy")+"; img-src 'self' data: blob:; style-src 'self' 'nonce-"+nonce+"'")
		}
		http.ServeContent(w, r, path, time.Time{}, bytes.NewReader(data))
		return
	case "/healthz":
		sendJSON(w, 200, map[string]bool{"alive": true})
		return
	case "/api/v1/openapi.json":
		h.Set("Content-Type", "application/json; charset=utf-8")
		http.ServeContent(w, r, "openapi.json", time.Time{}, bytes.NewReader(openAPI))
		return
	case "/readyz", "/api/v1/status":
		st := s.status(lib)
		code := 200
		if path == "/readyz" && st.State != "ready" {
			code = 503
		}
		sendJSON(w, code, st)
		return
	}
	var download *transfer
	if strings.HasPrefix(path, "/api/v1/") {
		download = s.resourceAPI(w, r, lib)
		if download == nil {
			return
		}
	}
	if lib == nil || lib.Current == nil {
		http.Error(w, "no active catalog", 503)
		return
	}
	snap := lib.Current
	if path == "/catalog.json" || strings.HasPrefix(path, "/catalogs/") {
		if path != "/catalog.json" {
			id, ok := strings.CutSuffix(strings.TrimPrefix(path, "/catalogs/"), ".json")
			rev, found := lib.Revisions[id]
			if !ok || !found {
				http.NotFound(w, r)
				return
			}
			snap = rev.Snapshot
		}
		h.Set("Content-Type", "application/json")
		h.Set("ETag", `"`+snap.ID+`"`)
		h.Set("Cache-Control", "no-cache")
		http.ServeContent(w, r, "catalog.json", time.Time{}, bytes.NewReader(snap.Raw))
		return
	}
	if download != nil {
		if download.object != "" {
			path = "/objects/" + download.object
		} else {
			path = "/packages/" + download.archiveID + ".zip"
		}
	}
	if !strings.HasPrefix(path, "/objects/") && !strings.HasPrefix(path, "/packages/") {
		http.NotFound(w, r)
		return
	}
	select {
	case s.transfers <- struct{}{}:
		defer func() { <-s.transfers }()
	default:
		h.Set("Retry-After", "3")
		http.Error(w, "busy", 503)
		return
	}
	stream := &meter{ResponseWriter: w, bytes: &s.bytes, controller: http.NewResponseController(w)}
	if id, ok := strings.CutPrefix(path, "/objects/"); ok {
		size, exists := lib.Objects[id]
		if !exists {
			http.NotFound(w, r)
			return
		}
		f, err := s.reader.Open(id, size)
		if err != nil {
			log.Printf("对象 %s 不可用: %v", id, err)
			http.Error(w, "object unavailable", 503)
			return
		}
		defer f.Close()
		h.Set("Content-Type", "application/octet-stream")
		h.Set("ETag", `"`+id+`"`)
		if download != nil {
			h.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": download.filename}))
			h.Set("Cache-Control", "no-cache")
		} else {
			h.Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		http.ServeContent(stream, r, id, time.Time{}, f)
	} else {
		id, ok := strings.CutSuffix(strings.TrimPrefix(path, "/packages/"), ".zip")
		if ver := r.URL.Query().Get("revision"); ver != "" {
			snap = lib.Revisions[ver].Snapshot
		}
		if !ok || snap == nil {
			http.NotFound(w, r)
			return
		}
		var packages []catalog.Package
		if download != nil {
			packages = download.packs
		} else {
			packages = snap.Resolve(id, r.URL.Query().Get("deps") == "1")
		}
		if len(packages) == 0 {
			http.NotFound(w, r)
			return
		}
		if err := s.archive(stream, r, id, packages); err != nil {
			if r.Context().Err() == nil {
				log.Printf("打包 %s 失败: %v", id, err)
			}
			if stream.code != 0 {
				panic(http.ErrAbortHandler)
			}
			h.Del("Content-Disposition")
			http.Error(w, "package unavailable", 503)
			return
		}
	}
	if r.Method == "GET" && (stream.code == 200 || stream.code == 206) && !stream.failed && r.Context().Err() == nil {
		s.served.Add(1)
	}
}

type meter struct {
	http.ResponseWriter
	bytes        *atomic.Int64
	code         int
	failed       bool
	controller   *http.ResponseController
	nextDeadline time.Time
}

func (w *meter) WriteHeader(code int) { w.code = code; w.ResponseWriter.WriteHeader(code) }
func (w *meter) Write(b []byte) (int, error) {
	// Keep slow, moving downloads alive without letting a stalled connection
	// occupy a transfer slot indefinitely.
	if now := time.Now(); now.After(w.nextDeadline) {
		_ = w.controller.SetWriteDeadline(now.Add(2 * time.Minute))
		w.nextDeadline = now.Add(15 * time.Second)
	}
	if w.code == 0 {
		w.WriteHeader(http.StatusOK)
	}
	n, err := w.ResponseWriter.Write(b)
	if err != nil {
		w.failed = true
	}
	if w.code == 200 || w.code == 206 {
		w.bytes.Add(int64(n))
	}
	return n, err
}

// Write directly to the response, without a temporary ZIP on the storage disk.
func (s *Server) archive(w http.ResponseWriter, r *http.Request, id string, packages []catalog.Package) error {
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+id+`.zip"`)
	if r.Method == "HEAD" {
		return nil
	}
	writer := zip.NewWriter(w)
	for _, p := range packages {
		for _, entry := range p.Files {
			if err := r.Context().Err(); err != nil {
				return err
			}
			f, err := s.reader.Open(entry.SHA256, entry.Size)
			if err != nil {
				return err
			}
			dest, err := writer.CreateHeader(&zip.FileHeader{Name: entry.ArchiveName(p.ID), Method: zip.Store})
			if err == nil {
				_, err = io.CopyN(dest, f, entry.Size)
			}
			f.Close()
			if err != nil {
				return err
			}
		}
	}
	return writer.Close()
}
