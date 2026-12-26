package web

import (
	"archive/zip"
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"resource-store/internal/catalog"
	"resource-store/internal/store"
)

type fixture struct {
	s   *Server
	dir string
}

func setup(t *testing.T) fixture {
	t.Helper()
	root := t.TempDir()
	db, err := store.Open(root, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	s := New(db, 12)
	if err = s.Reload(); err != nil {
		t.Fatal(err)
	}
	return fixture{s, root}
}

func (f fixture) add(t *testing.T, id, version, body string, deps ...string) string {
	t.Helper()
	src := t.TempDir()
	if err := os.WriteFile(filepath.Join(src, "data file"), []byte(body), 0644); err != nil {
		t.Fatal(err)
	}
	p := catalog.Package{ID: id, Name: id, Version: version, Category: "test", Requires: deps}
	r, err := f.s.disk.Add(t.Context(), src, p, false)
	if err != nil {
		t.Fatal(err)
	}
	return r.Revision
}

func (f fixture) request(t *testing.T, method, path string, code int, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, path, nil)
	for i := 0; i < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	out := httptest.NewRecorder()
	f.s.ServeHTTP(out, r)
	if out.Code != code {
		t.Fatalf("%s %s got %d, expected %d", method, path, out.Code, code)
	}
	return out
}

func TestDownloads(t *testing.T) {
	f := setup(t)
	f.request(t, "GET", "/healthz", 200)
	f.request(t, "GET", "/readyz", 503)
	f.request(t, "GET", "/catalog.json", 503)
	for _, path := range []string{"/", "/app.js", "/logo.svg", "/style.css"} {
		f.request(t, "GET", path, 200)
	}
	f.add(t, "base", "1", "")
	rev := f.add(t, "sample", "2", "0123456789", "base")
	if err := f.s.Reload(); err != nil {
		t.Fatal(err)
	}
	f.request(t, "GET", "/readyz", 200)
	manifest := f.request(t, "GET", "/catalog.json", 200)
	if catalog.Digest(manifest.Body.Bytes()) != rev {
		t.Fatal("server reencoded catalog")
	}
	url := "/objects/" + catalog.Digest([]byte("0123456789"))
	out := f.request(t, "GET", url, 206, "Range", "bytes=4-")
	if out.Header().Get("Content-Range") != "bytes 4-9/10" || out.Body.String() != "456789" {
		t.Fatal("resume failed")
	}
	f.request(t, "GET", url, 304, "If-None-Match", out.Header().Get("ETag"))
	f.request(t, "GET", url, 416, "Range", "bytes=10-")
	if out = f.request(t, "HEAD", url, 200); out.Header().Get("Content-Length") != "10" || out.Body.Len() != 0 {
		t.Fatal("invalid HEAD")
	}
	f.request(t, "GET", "/objects/"+catalog.Digest(nil), 200)
	orphan := catalog.Digest([]byte("unused"))
	if err := os.WriteFile(filepath.Join(f.dir, "objects", orphan), []byte("unused"), 0644); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/catalogs/foo.json", "/objects/" + orphan, "/objects/../catalog.json", "/packages/unknown.zip", "/packages/base.zip?revision=bad", "/revisions/", "/objects/"} {
		f.request(t, "GET", path, 404)
	}
	for _, method := range []string{"POST", "PUT", "DELETE", "PATCH"} {
		f.request(t, method, url, 405)
	}
	for i := 0; i < cap(f.s.transfers); i++ {
		f.s.transfers <- struct{}{}
	}
	if f.request(t, "GET", url, 503).Header().Get("Retry-After") == "" {
		t.Fatal("missing retry hint")
	}
	f.request(t, "GET", "/healthz", 200)
}

func TestStreamingArchiveAndHistory(t *testing.T) {
	f := setup(t)
	first := f.add(t, "base", "1", "one")
	second := f.add(t, "child", "1", "two", "base")
	if err := f.s.disk.Rollback(t.Context(), first); err != nil {
		t.Fatal(err)
	}
	if err := f.s.Reload(); err != nil {
		t.Fatal(err)
	}
	f.request(t, "GET", "/packages/child.zip", 404)
	f.request(t, "GET", "/objects/"+catalog.Digest([]byte("two")), 200)
	f.request(t, "GET", "/catalogs/"+second+".json", 200)
	for i, q := range []string{"", "&deps=1"} {
		path := "/packages/child.zip?revision=" + second + q
		out := f.request(t, "GET", path, 200)
		if out.Header().Get("Content-Type") != "application/zip" {
			t.Fatal("wrong ZIP metadata")
		}
		archive, err := zip.NewReader(bytes.NewReader(out.Body.Bytes()), int64(out.Body.Len()))
		if err != nil || len(archive.File) != 1+i {
			t.Fatal("wrong ZIP entries", err)
		}
		for _, entry := range archive.File {
			rd, err := entry.Open()
			if err != nil {
				t.Fatal(err)
			}
			b, err := io.ReadAll(rd)
			rd.Close()
			expect := map[string]string{"base/data file": "one", "child/data file": "two"}
			if err != nil || expect[entry.Name] != string(b) {
				t.Fatal("wrong file", entry.Name, err)
			}
		}
	}
}

func TestFailedReloadAndRepair(t *testing.T) {
	f := setup(t)
	rev := f.add(t, "p", "1", "valid")
	if err := f.s.Reload(); err != nil {
		t.Fatal(err)
	}
	write := func(path, data string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(f.dir, path), []byte(data), 0644); err != nil {
			t.Fatal(err)
		}
	}
	old := f.request(t, "GET", "/catalog.json", 200).Body.String()
	write("catalog.json", "{")
	if f.s.Reload() == nil {
		t.Fatal("incomplete catalog loaded")
	}
	f.request(t, "GET", "/readyz", 503)
	if catalog.Digest(f.request(t, "GET", "/catalog.json", 200).Body.Bytes()) != rev {
		t.Fatal("lost known-good catalog")
	}
	write("catalog.json", old)
	if err := f.s.Reload(); err != nil {
		t.Fatal(err)
	}
	object := "objects/" + catalog.Digest([]byte("valid"))
	write(object, "wrong")
	f.request(t, "GET", "/"+object, 503)
	f.request(t, "GET", "/packages/p.zip", 503)
	f.request(t, "GET", "/readyz", 503)
	write(object, "valid")
	f.s.reader.RetryFailures()
	f.request(t, "GET", "/readyz", 200)
	f.request(t, "GET", "/"+object, 200)
}

func TestWatchConcurrentReaders(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	done := make(chan struct{})
	go func() { defer close(done); f.s.Watch(ctx, time.Millisecond) }()
	t.Cleanup(func() { <-done })
	wait := func(id string) {
		t.Helper()
		deadline := time.Now().Add(4 * time.Second)
		for time.Now().Before(deadline) {
			if lib := f.s.library.Load(); lib.Current != nil && lib.Current.ID == id {
				return
			}
			time.Sleep(time.Millisecond)
		}
		t.Fatal("timed out waiting for reload")
	}
	wait(f.add(t, "p", "1", "first"))
	h := httptest.NewServer(f.s)
	defer h.Close()
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 12; j++ {
				resp, err := http.Get(h.URL + "/objects/" + catalog.Digest([]byte("first")))
				if err != nil {
					t.Error(err)
					return
				}
				raw, err := io.ReadAll(resp.Body)
				resp.Body.Close()
				if err != nil || resp.StatusCode != 200 || string(raw) != "first" {
					t.Error("reader interrupted", err)
				}
			}
		}()
	}
	wait(f.add(t, "p", "2", "second"))
	wg.Wait()
}
