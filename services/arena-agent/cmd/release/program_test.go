package main

import (
	"arena-agent/internal/release"
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestProgramSigningBindsProductAndPreservesInputs(t *testing.T) {
	public, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	archive, manifest := filepath.Join(dir, "fixture.tar.gz"), filepath.Join(dir, "fixture.json")
	data := []byte("unsigned input")
	if err := os.WriteFile(archive, data, 0600); err != nil {
		t.Fatal(err)
	}
	sign := func(source, dest string) error { return signProgram(key, "fixture", "amd64", "1.0.0", source, dest) }
	if err := sign(archive, manifest); err != nil {
		t.Fatal(err)
	}
	var p release.Program
	raw, err := os.ReadFile(manifest)
	if err != nil || json.Unmarshal(raw, &p) != nil || !p.Verify(public, "amd64") || p.Verify(public, "arm64") {
		t.Fatal("invalid program manifest")
	}
	if info, err := os.Stat(manifest); err != nil || info.Mode() != 0600 {
		t.Fatal("manifest not private")
	}
	agent := release.Sign(key, "amd64", p.Version, data)
	agent.Signature, p.Signature = p.Signature, agent.Signature
	if agent.Verify(public, "amd64") || p.Verify(public, "amd64") {
		t.Fatal("program and Agent signatures are interchangeable")
	}
	link := filepath.Join(dir, "alias")
	if err := os.Symlink(archive, link); err != nil {
		t.Fatal(err)
	}
	if sign(archive, archive) == nil || sign(archive, manifest) == nil || sign(archive, link) == nil ||
		sign(link, filepath.Join(dir, "other.json")) == nil {
		t.Fatal("followed a link or replaced an existing file")
	}
	for path, want := range map[string][]byte{manifest: raw, archive: data} {
		if got, err := os.ReadFile(path); err != nil || !bytes.Equal(got, want) {
			t.Fatal("input modified")
		}
	}
	if err := signProgram(key, "bad/name", "any", "1.0.0", archive, filepath.Join(dir, "invalid.json")); err == nil {
		t.Fatal("invalid identity signed")
	}
}
