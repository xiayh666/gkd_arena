package main

import (
	"archive/tar"
	"arena-agent/internal/release"
	"bytes"
	"compress/gzip"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// The fixture signs malformed metadata too. Rejection must depend on the
// field semantics even if the signer agreed to these exact bytes.
func programSecurityRelease(key ed25519.PrivateKey, version string, archive []byte) programRelease {
	hash := sha256.Sum256(archive)
	p := programRelease{ID: "heavy", Version: version, Arch: runtime.GOARCH, Size: int64(len(archive)),
		SHA256: hex.EncodeToString(hash[:]), Signer: release.Fingerprint(key.Public().(ed25519.PublicKey))}
	p.Signature = hex.EncodeToString(ed25519.Sign(key, release.Program(p).Signed()))
	return p
}

func programSecurityArchive(t *testing.T, headers ...tar.Header) []byte {
	t.Helper()
	var data bytes.Buffer
	gz := gzip.NewWriter(&data)
	tr := tar.NewWriter(gz)
	for _, h := range headers {
		if err := tr.WriteHeader(&h); err != nil {
			t.Fatal(err)
		}
		if h.Size > 0 {
			if _, err := io.WriteString(tr, strings.Repeat("x", int(h.Size))); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tr.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}

func TestProgramSignedConstraints(t *testing.T) {
	key := testKey(t)
	public := key.Public().(ed25519.PublicKey)
	p := programSecurityRelease(key, "1.0.0", []byte("test"))
	otherArch := "arm64"
	if runtime.GOARCH == otherArch {
		otherArch = "amd64"
	}
	for _, edit := range []func(*programRelease){
		func(v *programRelease) { v.ID = "../outside" },
		func(v *programRelease) { v.ID = "a/b" },
		func(v *programRelease) { v.Version = "../1.0.0" },
		func(v *programRelease) { v.Version = "1.0.01" },
		func(v *programRelease) { v.Version = "1.0.0-rc" },
		func(v *programRelease) { v.Version = "1000000.1.1" },
		func(v *programRelease) { v.Arch = otherArch },
		func(v *programRelease) { v.Size = 0 },
		func(v *programRelease) { v.Size = maxProgramArchive + 1 },
		func(v *programRelease) { v.SHA256 = strings.Repeat("z", 64) },
	} {
		bad := p
		edit(&bad)
		bad.Signature = hex.EncodeToString(ed25519.Sign(key, release.Program(bad).Signed()))
		if bad.verify(public) {
			t.Fatal("accepted malformed signed metadata")
		}
	}
	if p.verify(testKey(t).Public().(ed25519.PublicKey)) {
		t.Fatal("accepted an untrusted signing key")
	}
	p.Arch = "any"
	p.Signature = hex.EncodeToString(ed25519.Sign(key, release.Program(p).Signed()))
	if !p.verify(public) {
		t.Fatal("portable program rejected")
	}
	p.Signature = strings.Repeat("0", 128)
	if p.verify(public) {
		t.Fatal("invalid signature accepted")
	}
}

func TestProgramArchiveConventionsAndOwnerPermissions(t *testing.T) {
	key := testKey(t)
	store := &programStore{dir: filepath.Join(t.TempDir(), "programs"), key: key.Public().(ed25519.PublicKey)}
	archive := programSecurityArchive(t,
		tar.Header{Name: "./", Typeflag: tar.TypeDir},
		tar.Header{Name: "./bin/", Typeflag: tar.TypeDir},
		tar.Header{Name: "./bin/__init__.py", Mode: 0666},
		tar.Header{Name: "./bin/helper", Mode: 07777, Size: 3},
		tar.Header{Name: "config", Mode: 0644, Size: 2})
	rel := programSecurityRelease(key, "1.0.0", archive)
	source := bytes.NewReader(archive)
	if _, err := source.Seek(0, io.SeekEnd); err != nil {
		t.Fatal(err)
	}
	installed, err := store.installFrom(rel, source)
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]os.FileMode{"bin/helper": 0700, "bin/__init__.py": 0600, "config": 0600, programArchiveName: 0600} {
		if info, err := os.Lstat(filepath.Join(installed.Path, name)); err != nil || info.Mode() != want {
			t.Errorf("unexpected permission for %s", name)
		}
	}
	data, err := json.Marshal(installed)
	if err != nil || bytes.Contains(data, []byte(store.dir)) || bytes.Contains(data, []byte("\"path\"")) {
		t.Fatal("local program path disclosed")
	}
}

func TestProgramArchiveRejectionLeavesNoStagingFiles(t *testing.T) {
	key := testKey(t)
	store := &programStore{dir: t.TempDir(), key: key.Public().(ed25519.PublicKey)}
	good := tar.Header{Name: "bin/run", Mode: 0700, Size: 3}
	original := programSecurityArchive(t, good)
	broken := append([]byte(nil), original...)
	broken[len(broken)-1] ^= 1
	tooMany := make([]tar.Header, maxProgramEntries+1)
	for i := range tooMany {
		tooMany[i] = tar.Header{Name: fmt.Sprintf("file%d", i), Size: 1}
	}
	archives := map[string][]byte{
		"empty":         programSecurityArchive(t),
		"no-payload":    programSecurityArchive(t, tar.Header{Name: "__init__.py"}),
		"duplicate":     programSecurityArchive(t, good, good),
		"checksum":      broken,
		"truncated":     original[:len(original)-5],
		"trailing":      append(append([]byte(nil), original...), 1),
		"second-member": append(append([]byte(nil), original...), original...),
		"too-many":      programSecurityArchive(t, tooMany...),
	}
	for _, name := range []string{"../out", "/absolute", "a/../../out", "a\\b", "./../outside", "program.json", "./program.json/sub", "./program.tar.gz"} {
		archives[name] = programSecurityArchive(t, good, tar.Header{Name: name, Size: 1})
	}
	for _, kind := range []byte{tar.TypeLink, tar.TypeSymlink, tar.TypeFifo} {
		header := tar.Header{Name: "bad", Typeflag: kind}
		if kind != tar.TypeFifo {
			header.Linkname = "../target"
		}
		archives[fmt.Sprintf("type-%d", kind)] = programSecurityArchive(t, good, header)
	}
	for name, archive := range archives {
		t.Run(name, func(t *testing.T) {
			rel := programSecurityRelease(key, "1.0.0", archive)
			if _, err := store.install(rel, archive); err == nil {
				t.Fatal("unsafe archive accepted")
			}
			files, err := os.ReadDir(filepath.Join(store.dir, rel.ID))
			if err != nil || len(files) != 0 {
				t.Fatal("failed install left staging or destination files")
			}
		})
	}
	rel := programSecurityRelease(key, "1.0.0", original)
	for _, payload := range [][]byte{broken, original[:len(original)-1], append(append([]byte(nil), original...), 0)} {
		if _, err := store.install(rel, payload); !errors.Is(err, errProgramMismatch) {
			t.Fatal("mismatch not reported")
		}
	}
	if _, err := store.install(rel, original); err != nil {
		t.Fatal("failed attempts blocked a valid retry", err)
	}
	if _, err := store.install(rel, original); err == nil {
		t.Fatal("duplicate release installed")
	}
	if entries, err := os.ReadDir(filepath.Join(store.dir, rel.ID)); err != nil || len(entries) != 1 || entries[0].Name() != rel.Version {
		t.Fatal("unexpected files after installation")
	}
}

func TestProgramSelectionUsesActualHistoryAndChecksArchive(t *testing.T) {
	key := testKey(t)
	store := &programStore{dir: t.TempDir(), key: key.Public().(ed25519.PublicKey)}
	archive := programSecurityArchive(t, tar.Header{Name: "run", Mode: 0700, Size: 3})
	install := func(version string) {
		t.Helper()
		rel := programSecurityRelease(key, version, archive)
		if _, err := store.install(rel, archive); err != nil {
			t.Fatal(err)
		}
	}
	install("1.9.0")
	install("1.10.0")
	if _, _, err := store.openActive("heavy"); err == nil {
		t.Fatal("installation implicitly selected a version")
	}
	for _, v := range []string{"1.10.0", "1.9.0", "1.9.0"} {
		if err := store.activate("heavy", v); err != nil {
			t.Fatal(err)
		}
	}
	install("3.0.0")
	if err := store.rollback("heavy", "3.0.0"); err == nil {
		t.Fatal("rolled back to a never-activated version")
	}
	items, err := store.list()
	if err != nil || len(items) != 3 || !items[0].Active || !items[1].Previous || items[2].Previous {
		t.Fatal("actual history or numeric version ordering lost")
	}
	if err := store.rollback("heavy", "1.10.0"); err != nil {
		t.Fatal(err)
	}
	if err := store.rollback("heavy", "1.10.0"); err == nil {
		t.Fatal("stale rollback repeated")
	}
	rel, f, err := store.openActive("heavy")
	if err != nil || rel.Version != "1.10.0" {
		t.Fatal("wrong active archive", err)
	}
	data, err := io.ReadAll(f)
	if err != nil || !bytes.Equal(data, archive) {
		t.Fatal("active archive not rewound")
	}
	if _, err := f.Write([]byte("x")); err == nil {
		t.Fatal("returned writable archive")
	}
	_ = f.Close()
	damaged := append([]byte(nil), archive...)
	damaged[0] ^= 1
	for _, v := range []string{"1.9.0", "1.10.0"} {
		if err := os.WriteFile(filepath.Join(store.root("heavy", v), programArchiveName), damaged, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if store.rollback("heavy", "1.9.0") == nil || store.activate("heavy", "1.10.0") == nil {
		t.Fatal("accepted tampered archive")
	}
	if _, _, err := store.openActive("heavy"); err == nil {
		t.Fatal("exported tampered archive")
	}
	if sel, err := store.selection("heavy"); err != nil || sel.Current != "1.10.0" || sel.Previous != "1.9.0" {
		t.Fatal("failed selection changed activation record")
	}
}

func TestProgramSymlinksAndMetadataBinding(t *testing.T) {
	key := testKey(t)
	archive := programSecurityArchive(t, tar.Header{Name: "run", Size: 2})
	rel := programSecurityRelease(key, "1.0.0", archive)
	for _, kind := range []string{"store", "id", "version", "metadata", "archive", "swapped", "active", "active.tmp"} {
		t.Run(kind, func(t *testing.T) {
			store := &programStore{dir: filepath.Join(t.TempDir(), "programs"), key: key.Public().(ed25519.PublicKey)}
			installed, err := store.install(rel, archive)
			if err != nil {
				t.Fatal(err)
			}
			outside := filepath.Join(t.TempDir(), "outside")
			switch kind {
			case "active", "active.tmp":
				if err := os.WriteFile(outside, []byte("untouched"), 0600); err != nil {
					t.Fatal(err)
				}
				target := filepath.Join(store.dir, rel.ID, kind)
				if err := os.Symlink(outside, target); err != nil {
					t.Fatal(err)
				}
				if store.activate(rel.ID, "9.0.0") == nil {
					t.Fatal("unknown version activated")
				}
				if _, err := os.Readlink(target); err != nil {
					t.Fatal("failed activation removed old entry")
				}
				if err := store.activate(rel.ID, rel.Version); err != nil {
					t.Fatal(err)
				}
				if data, err := os.ReadFile(outside); err != nil || string(data) != "untouched" {
					t.Fatal("modified symlink target")
				}
				return
			case "swapped":
				installed.programRelease = programSecurityRelease(key, "2.0.0", archive)
				raw, _ := json.Marshal(installed)
				if err := os.WriteFile(store.metadata(rel.ID, rel.Version), raw, 0600); err != nil {
					t.Fatal(err)
				}
			default:
				path := map[string]string{"store": store.dir, "id": filepath.Join(store.dir, rel.ID), "version": installed.Path,
					"metadata": store.metadata(rel.ID, rel.Version), "archive": filepath.Join(installed.Path, programArchiveName)}[kind]
				if err := os.Rename(path, outside); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(outside, path); err != nil {
					t.Fatal(err)
				}
			}
			if store.activate(rel.ID, rel.Version) == nil {
				t.Fatal("accepted indirect or mismatched release")
			}
			if kind == "store" || kind == "id" {
				if _, err := store.install(programSecurityRelease(key, "2.0.0", archive), archive); err == nil {
					t.Fatal("installed through directory symlink")
				}
			}
		})
	}
}

func TestProgramInventoryBound(t *testing.T) {
	key := testKey(t)
	store := &programStore{dir: t.TempDir(), key: key.Public().(ed25519.PublicKey)}
	archive := programSecurityArchive(t, tar.Header{Name: "run", Size: 1})
	// Only the signed metadata is needed for inventory. No large payloads.
	for i := 0; i < maxInstalledPrograms; i++ {
		rel := programSecurityRelease(key, fmt.Sprintf("1.0.%d", i), archive)
		if err := os.MkdirAll(store.root(rel.ID, rel.Version), 0700); err != nil {
			t.Fatal(err)
		}
		meta, _ := json.Marshal(installedProgram{programRelease: rel, InstalledAt: time.Unix(0, 0).UTC().Format(time.RFC3339)})
		if err := os.WriteFile(store.metadata(rel.ID, rel.Version), meta, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if items, err := store.list(); err != nil || len(items) != maxInstalledPrograms {
		t.Fatal("wrong inventory size", err)
	}
	if _, err := store.install(programSecurityRelease(key, "2.0.0", archive), archive); err == nil {
		t.Fatal("exceeded inventory limit")
	}
}

func TestProgramCleanupIsScopedToInterruptedWork(t *testing.T) {
	store := &programStore{dir: filepath.Join(t.TempDir(), "programs")}
	if err := store.cleanStaging(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(store.dir); !os.IsNotExist(err) {
		t.Fatal("created an empty program store")
	}
	id := filepath.Join(store.dir, "heavy")
	version := filepath.Join(id, "1.2.3")
	if err := os.MkdirAll(version, 0700); err != nil {
		t.Fatal(err)
	}
	temp := func(dir, prefix string) string {
		t.Helper()
		f, err := os.CreateTemp(dir, prefix)
		if err != nil {
			t.Fatal(err)
		}
		if err := f.Close(); err != nil {
			t.Fatal(err)
		}
		return f.Name()
	}
	upload := temp(store.dir, ".upload-")
	meta := temp(id, ".meta-")
	staging, err := os.MkdirTemp(id, ".staging-")
	if err != nil {
		t.Fatal(err)
	}
	external := t.TempDir()
	target := temp(external, ".meta-")
	preserved := []string{target, version, temp(version, ".meta-"), temp(id, ".upload-"), temp(store.dir, ".meta-"), temp(id, ".staging-")}
	for _, name := range []string{"active", ".meta-keep", ".meta-00", ".meta-4294967296"} {
		file := filepath.Join(id, name)
		if err := os.WriteFile(file, []byte("keep"), 0600); err != nil {
			t.Fatal(err)
		}
		preserved = append(preserved, file)
	}
	for _, name := range []string{filepath.Join(store.dir, "linked"), filepath.Join(store.dir, ".upload-123"), filepath.Join(id, ".staging-456"), filepath.Join(id, ".meta-789")} {
		if err := os.Symlink(external, name); err != nil {
			t.Fatal(err)
		}
		preserved = append(preserved, name)
	}
	if err := os.Symlink(external, filepath.Join(staging, "subdir")); err != nil {
		t.Fatal(err)
	}
	if err := store.cleanStaging(); err != nil {
		t.Fatal(err)
	}
	if err := store.cleanStaging(); err != nil {
		t.Fatal("cleanup not idempotent", err)
	}
	for _, path := range []string{upload, meta, staging} {
		if _, err := os.Lstat(path); !os.IsNotExist(err) {
			t.Errorf("temporary entry remains: %s", path)
		}
	}
	for _, path := range preserved {
		if _, err := os.Lstat(path); err != nil {
			t.Errorf("unrelated entry removed: %s", path)
		}
	}
	link := filepath.Join(t.TempDir(), "programs")
	if err := os.Symlink(external, link); err != nil {
		t.Fatal(err)
	}
	store.dir = link
	if err := store.cleanStaging(); err == nil {
		t.Fatal("followed store symlink")
	}
}
