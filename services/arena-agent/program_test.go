package main

import (
	"archive/tar"
	"arena-agent/internal/release"
	"bytes"
	"compress/gzip"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func testProgramRelease(t *testing.T, key ed25519.PrivateKey, archive []byte) programRelease {
	t.Helper()
	sum := sha256.Sum256(archive)
	p := programRelease{ID: "heavy-left", Version: "1.2.3", Arch: runtime.GOARCH, Size: int64(len(archive)), SHA256: hex.EncodeToString(sum[:]), Signer: release.Fingerprint(key.Public().(ed25519.PublicKey))}
	p.Signature = hex.EncodeToString(ed25519.Sign(key, release.Program(p).Signed()))
	return p
}

func testArchive(t *testing.T, name, body string) []byte {
	t.Helper()
	var out bytes.Buffer
	gz := gzip.NewWriter(&out)
	tr := tar.NewWriter(gz)
	h := &tar.Header{Name: name, Mode: 0700, Size: int64(len(body))}
	if err := tr.WriteHeader(h); err != nil {
		t.Fatal(err)
	}
	if _, err := tr.Write([]byte(body)); err != nil {
		t.Fatal(err)
	}
	if err := tr.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func testKey(t *testing.T) ed25519.PrivateKey {
	t.Helper()
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func TestProgramReleaseBindsIdentityAndArchitecture(t *testing.T) {
	key := testKey(t)
	archive := testArchive(t, "bin/heavy-left", "ok")
	p := testProgramRelease(t, key, archive)
	if !p.verify(key.Public().(ed25519.PublicKey)) {
		t.Fatal("valid release rejected")
	}
	for _, mutate := range []func(*programRelease){
		func(v *programRelease) { v.ID = "other" },
		func(v *programRelease) { v.Version = "1.2.4" },
		func(v *programRelease) { v.Arch = "wrong" },
		func(v *programRelease) { v.Size++ },
		func(v *programRelease) {
			v.SHA256 = "0" + v.SHA256[1:]
			if v.SHA256 == p.SHA256 {
				v.SHA256 = "1" + p.SHA256[1:]
			}
		},
		func(v *programRelease) { v.Signer = "00000000000000000000000000000000" },
	} {
		copy := p
		mutate(&copy)
		if copy.verify(key.Public().(ed25519.PublicKey)) {
			t.Error("mutated release accepted")
		}
	}
}

func TestProgramArchiveRejectsUnsafeEntries(t *testing.T) {
	key := testKey(t)
	dir := t.TempDir()
	store := &programStore{dir: dir, key: key.Public().(ed25519.PublicKey)}
	for _, name := range []string{"../escape", "/absolute", "a\\b", "program.json"} {
		archive := testArchive(t, name, "bad")
		rel := testProgramRelease(t, key, archive)
		if _, err := store.install(rel, archive); err == nil {
			t.Errorf("accepted unsafe archive entry %q", name)
		}
		if _, err := os.Stat(filepath.Join(dir, "escape")); err == nil {
			t.Fatal("archive escaped store")
		}
	}
	// A regular archive with a nested executable is accepted and installed atomically.
	archive := testArchive(t, "bin/heavy-left", "ok")
	rel := testProgramRelease(t, key, archive)
	installed, err := store.install(rel, archive)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(installed.Path, "bin/heavy-left")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(installed.Path, "program.json")); err != nil {
		t.Fatal(err)
	}
}

func TestProgramStoreActivateAndRollback(t *testing.T) {
	key := testKey(t)
	store := &programStore{dir: t.TempDir(), key: key.Public().(ed25519.PublicKey)}
	first := testArchive(t, "bin/heavy-left", "one")
	p1 := testProgramRelease(t, key, first)
	if _, err := store.install(p1, first); err != nil {
		t.Fatal(err)
	}
	if err := store.activate(p1.ID, p1.Version); err != nil {
		t.Fatal(err)
	}
	if err := store.rollback(p1.ID, "1.2.2"); err == nil {
		t.Fatal("rollback without previous version succeeded")
	}
	second := testArchive(t, "bin/heavy-left", "two")
	p2 := p1
	p2.Version = "1.2.4"
	sum := sha256.Sum256(second)
	p2.Size = int64(len(second))
	p2.SHA256 = hex.EncodeToString(sum[:])
	p2.Signature = hex.EncodeToString(ed25519.Sign(key, release.Program(p2).Signed()))
	if _, err := store.install(p2, second); err != nil {
		t.Fatal(err)
	}
	if err := store.activate(p2.ID, p2.Version); err != nil {
		t.Fatal(err)
	}
	if err := store.rollback(p2.ID, p1.Version); err != nil {
		t.Fatal(err)
	}
	active, err := os.ReadFile(store.activePath(p2.ID))
	if err != nil {
		t.Fatal(err)
	}
	var selected programSelection
	if err := json.Unmarshal(active, &selected); err != nil || selected.Current != "1.2.3" || selected.Previous != "1.2.4" {
		t.Fatalf("rollback selected %q", active)
	}
	items, err := store.list()
	if err != nil || len(items) != 2 {
		t.Fatalf("list = %d, %v", len(items), err)
	}
}

func TestProgramMetadataIsStrict(t *testing.T) {
	key := testKey(t)
	archive := testArchive(t, "bin/x", "x")
	rel := testProgramRelease(t, key, archive)
	store := &programStore{dir: t.TempDir(), key: key.Public().(ed25519.PublicKey)}
	p, err := store.install(rel, archive)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(filepath.Join(p.Path, "program.json"))
	var got installedProgram
	if json.Unmarshal(data, &got) != nil || !got.verify(key.Public().(ed25519.PublicKey)) {
		t.Fatal("invalid installed metadata")
	}
}
