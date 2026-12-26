package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestCommands(t *testing.T) {
	root := t.TempDir()
	data, src := filepath.Join(root, "data"), t.TempDir()
	t.Setenv("STORE_PATH", data)
	t.Setenv("STORE_RESERVE_MIB", "0")
	if err := os.WriteFile(filepath.Join(src, "model.glb"), []byte("cube"), 0644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"add", "-id", "demo", "-name", "演示", "-from", src, "-version", "1"},
		{"add", "-id", "demo-2", "-from", src, "-version", "1", "-requires", "demo"},
		{"verify", "-all"}, {"list"}, {"version"},
		{"publish", "-from", data, "-data", t.TempDir()},
	} {
		if err := run(t.Context(), args); err != nil {
			t.Fatal(args, err)
		}
	}
	for _, args := range [][]string{
		{"add", "-from", src}, {"publish"}, {"unknown"}, {"verify", "unexpected"},
		{"serve", "-limit", "0"}, {"rollback", "-revision", "bad"},
	} {
		if err := run(t.Context(), args); err == nil {
			t.Errorf("accepted %v", args)
		}
	}
}

func TestHealth(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/healthz" {
			w.WriteHeader(503)
		}
	}))
	defer s.Close()
	if err := run(t.Context(), []string{"health", "-url", s.URL + "/healthz"}); err != nil {
		t.Fatal(err)
	}
	if err := run(t.Context(), []string{"health", "-url", s.URL}); err == nil {
		t.Error("missed unavailable service")
	}
}
