package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

type gateway struct {
	db             *sql.DB
	origin         string
	dummy          string
	busy           chan struct{}
	auth           http.Handler
	web            *os.Root
	objects        map[string]string
	devicePreviews map[string][]byte
	index          []byte
	indexID        string
	peers          *peerService
}

const maxDevicePreview = 512 * 1024

var deviceModelPath = regexp.MustCompile(`^/assets/devices/([A-Za-z0-9_-]+\.glb)$`)

// A preview is a small, separate representation of a catalog model. Only
// declared models may be served. Keep the index and immutable bytes together.
func (g *gateway) devicePreview(dir, url string) (map[string]any, error) {
	match := deviceModelPath.FindStringSubmatch(url)
	if dir == "" || match == nil {
		return nil, nil
	}
	key := "/device-previews/" + match[1]
	data := g.devicePreviews[key]
	if data == nil {
		f, err := os.Open(filepath.Join(dir, match[1]))
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		defer f.Close()
		data, err = io.ReadAll(io.LimitReader(f, maxDevicePreview+1))
		if err != nil || len(data) < 20 || len(data) > maxDevicePreview || string(data[:4]) != "glTF" ||
			binary.LittleEndian.Uint32(data[4:]) != 2 || binary.LittleEndian.Uint32(data[8:]) != uint32(len(data)) ||
			len(g.devicePreviews) >= 32 {
			return nil, errors.New("invalid device preview")
		}
		g.devicePreviews[key] = data
	}
	sum := sha256.Sum256(data)
	return map[string]any{"url": key, "size": len(data), "sha256": hex.EncodeToString(sum[:])}, nil
}

func newGateway(db *sql.DB, cfg options) (*gateway, error) {
	g := &gateway{db: db, origin: cfg.origin, dummy: passwordHash("invalid user"), busy: make(chan struct{}, 2), objects: map[string]string{}}
	g.auth = g.accountRoutes()
	g.devicePreviews = make(map[string][]byte)
	raw, err := os.ReadFile(cfg.catalog)
	if err != nil {
		return nil, err
	}
	type file struct {
		Path   string
		Size   int64
		SHA256 string
	}
	type pack struct {
		ID, Name, Category, Version string
		Files                       []file
	}
	var catalog struct {
		Schema   int
		Packages []pack
	}
	if json.Unmarshal(raw, &catalog) != nil || catalog.Schema != 1 {
		return nil, errors.New("invalid asset catalog")
	}
	// Only the browser subset is transferred, with no host file paths.
	var index []map[string]any
	for _, pack := range catalog.Packages {
		var assets []map[string]any
		for _, file := range pack.Files {
			if name, ok := strings.CutPrefix(file.Path, "frontend/dist/"); ok {
				url := "/" + name
				if path.Clean(url) != url || (!strings.HasPrefix(url, "/assets/") && !strings.HasPrefix(url, "/experiments/obstacles-v2/")) || file.Size < 0 || file.Size > 1024*1024*1024 || file.SHA256 == "" {
					return nil, errors.New("invalid browser asset")
				}
				g.objects[url] = file.SHA256
				asset := map[string]any{"url": url, "size": file.Size, "sha256": file.SHA256}
				preview, err := g.devicePreview(cfg.previews, url)
				if err != nil {
					return nil, err
				}
				if preview != nil {
					asset["preview"] = preview
				}
				assets = append(assets, asset)
			}
		}
		if len(assets) > 0 {
			index = append(index, map[string]any{"id": pack.ID, "name": pack.Name, "category": pack.Category, "version": pack.Version, "files": assets})
		}
	}
	g.index, err = json.Marshal(index)
	if err != nil || len(g.index) > 2*1024*1024 {
		return nil, errors.New("invalid browser index")
	}
	sum := sha256.Sum256(g.index)
	g.indexID = hex.EncodeToString(sum[:])
	if len(g.objects) == 0 {
		return nil, errors.New("empty asset catalog")
	}
	if g.peers, err = newPeerService(cfg); err != nil {
		return nil, err
	}
	g.web, err = os.OpenRoot(cfg.web)
	if err != nil {
		g.peers.close()
		return nil, err
	}
	return g, nil
}

//go:embed worker-loader.js
var workerLoader []byte

var (
	workerPath  = regexp.MustCompile(`^/engines/arena-(?:mujoco|navigation|planner)-[0-9a-f]{64}\.js$`)
	pagePattern = regexp.MustCompile(`^/(?:login|register|users|settings(?:/(?:console|resources))?|resources|experiments/obstacles|(?:projects|robots|devices)(?:/.+)?)?/?$`)
	libraryList = regexp.MustCompile(`^/api/library/(?:resources|files|resources/[a-zA-Z0-9_.-]+/files)$`)
	libraryFile = regexp.MustCompile(`^/api/library/resources/[a-zA-Z0-9_.-]+/(?:download|files/[^/]+)$`)
)

func (g *gateway) serveFile(w http.ResponseWriter, r *http.Request, name string) {
	f, err := g.web.Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil || !stat.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	http.ServeContent(w, r, name, stat.ModTime(), f)
}

// Render the entry in one round trip. No account or model data is written
// to the static build. An older HTML file without a placeholder still works.
func (g *gateway) page(w http.ResponseWriter, r *http.Request) {
	page, err := g.web.ReadFile("index.html")
	if err != nil {
		unavailable(w)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Vary", "Cookie")
	if r.Method == http.MethodHead {
		return
	}
	if bytes.Contains(page, []byte("<!--arena-session-->")) {
		page = g.renderSession(r, page)
	}
	_, _ = w.Write(page)
}

func (g *gateway) renderSession(r *http.Request, page []byte) []byte {
	// If account storage is temporarily unavailable, let the application
	// retry the ordinary session request. Never assume a cached identity.
	me, err := g.session(r)
	if err != nil {
		return page
	}
	info, err := g.sessionInfo(r, me)
	if err != nil {
		return page
	}
	data, err := json.Marshal(info) // HTML delimiters are escaped inside inert JSON.
	if err != nil {
		return page
	}
	page = bytes.Replace(page, []byte("<!--arena-session-->"), data, 1)
	if me.allows("view") {
		page = bytes.Replace(page, []byte("<!--arena-preload:"), nil, 1)
		page = bytes.Replace(page, []byte(":arena-preload-->"), nil, 1)
	}
	return page
}

func (g *gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	read := r.Method == http.MethodGet || r.Method == http.MethodHead
	origin := r.Header.Get("Origin")
	if (origin != "" || !read) && origin != g.origin {
		denied(w)
		return
	}
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" && (!read || r.Header.Get("Sec-Fetch-Mode") != "navigate") {
		denied(w)
		return
	}
	p := r.URL.Path
	if path.Clean(p) != strings.TrimSuffix(p, "/") && p != "/" || strings.ContainsAny(p, "\\\x00\r\n") {
		http.NotFound(w, r)
		return
	}
	if strings.HasPrefix(p, "/api/account/") {
		if !read && r.Header.Get("X-Arena-Account") != "1" {
			denied(w)
			return
		}
		g.auth.ServeHTTP(w, r)
		return
	}
	if read && (pagePattern.MatchString(p) || p == "/index.html") {
		g.page(w, r)
		return
	}
	if read && shellPath(p, "/site-ui/") {
		g.serveFile(w, r, strings.TrimPrefix(p, "/"))
		return
	}
	m, err := g.session(r)
	if err != nil {
		unavailable(w)
		return
	}
	if m.ID == 0 {
		unauthorized(w)
		return
	}

	// The signed-in UI may open the authenticated WebSocket protocols above.
	// Plain file and private runtime URLs remain inaccessible over HTTP.
	if read && shellPath(p, "/site-app/") {
		// Workers require a response CSP distinct from the application page.
		// Return a small, fixed loader only. Executable assets travel on the
		// authenticated resource channel, never via HTTP.
		if strings.HasPrefix(p, "/site-app/arena-") {
			if !m.allows("workspace") {
				denied(w)
				return
			}
			name, ok := strings.CutPrefix(p, "/site-app/arena-init-")
			if !ok || !workerPath.MatchString("/engines/arena-"+name) || r.URL.RawQuery != "" || r.URL.RawPath != "" {
				http.NotFound(w, r)
				return
			}
			if stat, err := g.web.Stat("engines/arena-" + name); err != nil || !stat.Mode().IsRegular() {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
			_, _ = w.Write(workerLoader)
			return
		}
		if !m.allows("view") {
			denied(w)
			return
		}
		g.serveFile(w, r, strings.TrimPrefix(p, "/"))
		return
	}
	http.NotFound(w, r)
}

func shellPath(p, prefix string) bool {
	return strings.HasPrefix(p, prefix) && (path.Ext(p) == ".js" || path.Ext(p) == ".css") && !strings.Contains(strings.TrimPrefix(p, prefix), "/")
}
