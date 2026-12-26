package web

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"resource-store/internal/catalog"
)

func publishDemo(t *testing.T) fixture {
	t.Helper()
	f := setup(t)
	src := t.TempDir()
	if err := os.Mkdir(filepath.Join(src, "objects"), 0755); err != nil {
		t.Fatal(err)
	}
	file := func(name, label, group, content string) catalog.File {
		digest := catalog.Digest([]byte(content))
		if err := os.WriteFile(filepath.Join(src, "objects", digest), []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
		return catalog.File{Filename: name, Label: label, Group: group, Size: int64(len(content)), SHA256: digest}
	}
	c := catalog.Catalog{Schema: 1, Packages: []catalog.Package{
		{ID: "base", Category: "通用", Name: "驱动", Version: "1", Tags: []string{"设备", "驱动"}, Requires: []string{},
			Files: []catalog.File{file("motor 1.glb", "DM-J4310", "电机", "abcdef")}},
		{ID: "arm", Series: "demo", Category: "自定义分类", Name: "演示", Version: "2", Description: "示教", Tags: []string{"装配", "设备"}, Requires: []string{"base"},
			Files: []catalog.File{file("肩部.obj", "肩关节", "左臂", "left"), file("right.obj", "肩关节", "右臂", "right")}},
	}}
	body, err := json.Marshal(c)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(src, "catalog.json"), body, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err = f.s.disk.Publish(t.Context(), src, false); err != nil {
		t.Fatal(err)
	}
	if err = f.s.Reload(); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestSearchAndDirectDownload(t *testing.T) {
	f := publishDemo(t)
	for _, item := range []struct {
		path           string
		total, visible int
	}{
		{"resources", 2, 2}, {"resources?tag=设备&tag=装配", 1, 1},
		{"resources?category=通用&category=自定义分类", 2, 2},
		{"resources?format=.gLb&format=Obj", 2, 2},
		{"resources?format=stl", 0, 0}, {"resources?q=4310", 1, 1},
		{"files?resource=arm&group=左臂", 1, 1}, {"files?sort=-size&offset=1&limit=1", 3, 1},
		{"files?q=演示+右臂", 1, 1}, {"files?offset=10", 3, 0},
		{"files?q=" + catalog.Digest([]byte("abcdef"))[:10], 1, 1},
		{"resources/arm/files?q=肩关节", 2, 2},
	} {
		out := f.request(t, "GET", "/api/v1/"+item.path, 200)
		var page struct {
			Total    int
			Items    []json.RawMessage
			Revision string
		}
		if err := json.Unmarshal(out.Body.Bytes(), &page); err != nil || page.Total != item.total || page.Items == nil || len(page.Items) != item.visible || !catalog.IsDigest(page.Revision) {
			t.Errorf("%s: %s", item.path, out.Body.String())
		}
	}
	digestOnly := fileItem{text: "custom", SHA256: strings.Repeat("4310", 16)}
	if matchTokens([]string{"4310"}, "", &digestOnly) {
		t.Error("short model number matched a digest")
	}
	var result struct{ Items []resource }
	record := f.request(t, "GET", "/api/v1/resources?q=4310", 200)
	if err := json.Unmarshal(record.Body.Bytes(), &result); err != nil || len(result.Items) != 1 || result.Items[0].Match == nil {
		t.Fatal("missing file match")
	}
	r := result.Items[0]
	f.request(t, "GET", r.URL, 200)
	f.request(t, "GET", r.FilesURL, 200)
	file := r.Match
	if file.Name != "DM-J4310" || !strings.Contains(file.Download, "/motor%201.glb?revision=") {
		t.Fatal(file)
	}
	out := f.request(t, "GET", file.Download, 206, "Range", "bytes=1-3")
	if out.Body.String() != "bcd" || out.Header().Get("Content-Range") != "bytes 1-3/6" || !strings.Contains(out.Header().Get("Content-Disposition"), file.Filename) {
		t.Fatal("invalid file response")
	}
	f.request(t, "GET", file.Download, 304, "If-None-Match", out.Header().Get("ETag"))
	f.request(t, "GET", file.Download, 416, "Range", "bytes=12-20")
	u := "/api/v1/resources/arm/files/" + url.PathEscape("肩部.obj")
	if got := f.request(t, "GET", u, 200).Body.String(); got != "left" {
		t.Fatal(got)
	}
	if f.request(t, "HEAD", u, 200).Header().Get("Content-Length") != "4" {
		t.Fatal("HEAD without size")
	}
	f.add(t, "base", "2", "replaced")
	if err := f.s.Reload(); err != nil {
		t.Fatal(err)
	}
	if got := f.request(t, "GET", file.Download, 200).Body.String(); got != "abcdef" {
		t.Fatal("versioned link changed")
	}
}

func TestPublicArchiveIncludesSharedResourcesOnce(t *testing.T) {
	f := publishDemo(t)
	for _, test := range []struct {
		path  string
		names []string
	}{
		{"resources/arm/download", []string{"arm/肩部.obj", "arm/right.obj"}},
		{"download?resource=arm&resource=base&resource=arm&deps=1", []string{"base/motor 1.glb", "arm/肩部.obj", "arm/right.obj"}},
	} {
		out := f.request(t, "GET", "/api/v1/"+test.path, 200)
		archive, err := zip.NewReader(bytes.NewReader(out.Body.Bytes()), int64(out.Body.Len()))
		if err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, file := range archive.File {
			names = append(names, file.Name)
		}
		if !slices.Equal(names, test.names) {
			t.Fatalf("archive names %v", names)
		}
	}
}

func TestLegacyPathNeverAppearsInV1(t *testing.T) {
	f := setup(t)
	src := t.TempDir()
	for _, dir := range []string{"nested/client/a", "nested/client/b", "nested/client/c"} {
		folder := filepath.Join(src, dir)
		if err := os.MkdirAll(folder, 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(folder, "field.stl"), []byte(dir), 0644); err != nil {
			t.Fatal(err)
		}
	}
	_, err := f.s.disk.Add(t.Context(), src, catalog.Package{ID: "map", Name: "场地", Category: "任意", Version: "1"}, false)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.s.Reload(); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(f.request(t, "GET", "/catalog.json", 200).Body.String(), "nested/client") {
		t.Fatal("legacy manifest changed")
	}
	for _, suffix := range []string{"index.json", "resources", "files", "resources/map", "resources/map/files", "resources/map/download"} {
		res := f.request(t, "GET", "/api/v1/"+suffix, 200)
		if bytes.Contains(res.Body.Bytes(), []byte("map/nested/")) || bytes.Contains(res.Body.Bytes(), []byte(`"path":`)) {
			t.Fatal("legacy path in public response", suffix)
		}
	}
	if f.request(t, "GET", "/api/v1/resources/map/files/field-3.stl", 200).Body.String() != "nested/client/c" {
		t.Fatal("basename collision")
	}
	f.request(t, "GET", "/api/v1/resources/map/files/nested/client/a/field.stl", 404)
}

func TestResourcesContract(t *testing.T) {
	f := setup(t)
	for _, path := range []string{"index.json", "files", "resources"} {
		body := f.request(t, "GET", "/api/v1/"+path, 200).Body.String()
		if strings.Contains(body, "null") {
			t.Errorf("empty list was null %s", body)
		}
	}
	for code, paths := range map[int][]string{
		400: {"files?limit=0", "files?limit=201", "files?offset=-1", "resources?sort=foo", "download", "download?resource=demo&deps=yes", "files?q=" + strings.Repeat("X", 121)},
		404: {"files?revision=bad", "resources/unknown", "resources?resource=unknown", "download?resource=x", "unknown"},
	} {
		for _, path := range paths {
			body := f.request(t, "GET", "/api/v1/"+path, code).Body.String()
			if !strings.Contains(body, `"error":`) {
				t.Fatal(path, body)
			}
		}
	}
	var doc struct{ Paths map[string]any }
	if err := json.Unmarshal(f.request(t, "GET", "/api/v1/openapi.json", 200).Body.Bytes(), &doc); err != nil || len(doc.Paths) < 9 {
		t.Fatal("OpenAPI contract missing")
	}
	for _, asset := range []string{"/app.js", "/style.css", "/viewer.js", "/three.js", "/logo.svg"} {
		f.request(t, "GET", asset, 200)
	}
	index := f.request(t, "GET", "/", 200)
	if strings.Contains(index.Body.String(), "__STORE_NONCE__") || !strings.Contains(index.Header().Get("Content-Security-Policy"), "nonce-") {
		t.Fatal("inline styles not authorized with a nonce")
	}
	origin := "http://localhost:15173"
	endpoint := "/api/v1/resources"
	f.s.AllowedOrigins = []string{origin}
	call := func(method, path, caller string) http.Header {
		return f.request(t, method, path, map[string]int{"GET": 200, "OPTIONS": 204}[method], "Origin", caller).Header()
	}
	if call("OPTIONS", endpoint, origin).Get("Access-Control-Allow-Origin") != origin || call("GET", endpoint, origin).Get("Access-Control-Allow-Origin") != origin {
		t.Error("allowed client blocked")
	}
	if call("GET", endpoint, origin+"0").Get("Access-Control-Allow-Origin") != "" || call("GET", "/", origin).Get("Access-Control-Allow-Origin") != "" {
		t.Error("CORS outside API or origin list")
	}
}
