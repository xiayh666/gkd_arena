package main

import (
	"arena-agent/internal/release"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"testing"
)

func TestVerifySlotRequiresRegularFiles(t *testing.T) {
	key, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	body := []byte("verified candidate")
	manifest := release.Sign(private, runtime.GOARCH, "9.0.0", body)
	metadata, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"executable", "metadata"} {
		t.Run(kind, func(t *testing.T) {
			u := &updater{dir: t.TempDir(), key: key}
			path := u.binary("a")
			if err := os.WriteFile(path, body, 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path+".json", metadata, 0600); err != nil {
				t.Fatal(err)
			}
			if got, err := u.verifySlot("a"); err != nil || got != manifest {
				t.Fatal("valid release rejected", err)
			}
			for _, slot := range []string{"", "base", "c", "../a", "a/../../outside"} {
				if _, err := u.verifySlot(slot); err == nil {
					t.Fatal("invalid slot accepted")
				}
			}
			if kind == "metadata" {
				path += ".json"
			}
			original := filepath.Join(t.TempDir(), "original")
			if err := os.Rename(path, original); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(original, path); err != nil {
				t.Fatal(err)
			}
			if _, err := u.verifySlot("a"); err == nil {
				t.Fatal("accepted a link to valid external content")
			}
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if err := syscall.Mkfifo(path, 0600); err != nil {
				t.Fatal(err)
			}
			if _, err := u.verifySlot("a"); err == nil {
				t.Fatal("accepted FIFO")
			}
		})
	}
}

func TestReplaceFailureDoesNotLeaveTemporaryMetadata(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "active")
	if err := os.Mkdir(target, 0700); err != nil {
		t.Fatal(err)
	}
	if err := replace(target, []byte("replacement")); err == nil {
		t.Fatal("replaced a directory")
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) != 1 || !files[0].IsDir() {
		t.Fatal("failed rename did not leave the directory intact")
	}
}
