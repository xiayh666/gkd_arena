package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const emptyProgramCatalog = `{"schema":1,"releases":[]}`

func openProgramRoot(t *testing.T, data string) *os.Root {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.json"), []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = root.Close() })
	return root
}

func programFixture(payload string) vehicleProgram {
	digest := sha256.Sum256([]byte(payload))
	return vehicleProgram{
		ID: "control", Arch: "amd64", Version: "1.2.3", Size: int64(len(payload)),
		SHA256: hex.EncodeToString(digest[:]), Signer: strings.Repeat("b", 32), Signature: strings.Repeat("c", 128),
	}
}

func programCatalogJSON(t *testing.T, releases ...vehicleProgram) string {
	t.Helper()
	raw, err := json.Marshal(vehicleCatalog{Schema: 1, Releases: releases})
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestProgramIndexAcceptsEmptyAndSignedMetadata(t *testing.T) {
	index, err := programIndex(openProgramRoot(t, emptyProgramCatalog))
	if err != nil || index.Schema != 1 || len(index.Releases) != 0 {
		t.Fatalf("empty index = %#v, %v", index, err)
	}
	first := programFixture("test")
	second := first
	second.Arch = "arm64"
	index, err = programIndex(openProgramRoot(t, programCatalogJSON(t, first, second)))
	if err != nil || len(index.Releases) != 2 || index.Releases[0] != first || index.Releases[1] != second {
		t.Fatalf("release index = %#v, %v", index, err)
	}
}

func TestProgramIndexRejectsMalformedMetadata(t *testing.T) {
	first := programFixture("test")
	valid := programCatalogJSON(t, first)
	for name, data := range map[string]string{
		"unknown field":       `{"schema":1,"releases":[],"private":true}`,
		"duplicate field":     `{"schema":1,"releases":[],"releases":[]}`,
		"duplicate escaped":   `{"schema":1,"\u0073chema":1,"releases":[]}`,
		"invalid schema":      `{"schema":2,"releases":[]}`,
		"null releases":       `{"schema":1,"releases":null}`,
		"trailing data":       emptyProgramCatalog + "{}",
		"large index":         emptyProgramCatalog + strings.Repeat(" ", programIndexSize),
		"duplicate release":   programCatalogJSON(t, first, first),
		"duplicate id":        strings.Replace(valid, `"id":`, `"id":"ignored","id":`, 1),
		"case mismatch":       strings.Replace(valid, `"id":`, `"ID":`, 1),
		"extra release field": strings.Replace(valid, `"id":`, `"file":"private","id":`, 1),
		"path escape":         strings.Replace(valid, "control", "../escape", 1),
		"ambiguous arch":      strings.Replace(valid, "amd64", "other-amd64", 1),
		"invalid version":     strings.Replace(valid, "1.2.3", "01.2.3", 1),
		"empty archive":       strings.Replace(valid, `"size":4`, `"size":0`, 1),
		"large archive":       strings.Replace(valid, `"size":4`, `"size":335544321`, 1),
		"bad digest":          strings.Replace(valid, first.SHA256, strings.Repeat("A", 64), 1),
		"bad signer":          strings.Replace(valid, first.Signer, "missing", 1),
		"bad signature":       strings.Replace(valid, first.Signature, "short", 1),
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := programIndex(openProgramRoot(t, data)); err == nil {
				t.Fatal("accepted invalid program catalog")
			}
		})
	}
}

func TestPrivateProgramsOnlyOnAuthorizedChannelAndWhileListed(t *testing.T) {
	g, _ := setup(t)
	admin := signin(t, g, "login", adminBody)
	pc := openTestPeer(t, g, admin)
	const payload = "synthetic archive"
	release := programFixture(payload)
	catalog := programCatalogJSON(t, release)
	index := resourceRequest{Path: "/programs/index.json"}
	archive := resourceRequest{Path: "/programs/" + release.filename()}
	checkTransfer(t, pc, index, nil, 200, emptyProgramCatalog)
	if err := g.web.Mkdir("programs", 0700); err != nil {
		t.Fatal(err)
	}
	write := func(req resourceRequest, value string) {
		t.Helper()
		if err := g.web.WriteFile(strings.TrimPrefix(req.Path, "/"), []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(archive, payload)
	checkTransfer(t, pc, index, nil, 200, emptyProgramCatalog)
	checkTransfer(t, pc, archive, nil, 404, "")
	write(index, catalog)
	for _, req := range []resourceRequest{archive, index} {
		call(t, g, nil, "GET", req.Path, "", 401)
		call(t, g, admin, "GET", req.Path, "", 404)
	}
	checkTransfer(t, pc, index, nil, 200, catalog)
	checkTransfer(t, pc, archive, nil, 200, payload)
	write(index, emptyProgramCatalog)
	checkTransfer(t, pc, archive, nil, 404, "")
	write(index, catalog)
	write(archive, "short")
	checkTransfer(t, pc, archive, nil, 404, "")
	write(index, "{}")
	checkTransfer(t, pc, index, nil, 503, "")
	checkTransfer(t, pc, archive, nil, 503, "")
}

func TestPrivateProgramFilesRejectSymlinks(t *testing.T) {
	dir := openProgramRoot(t, emptyProgramCatalog)
	// Even a target inside the private root must not be reached by a link.
	if err := dir.Symlink("index.json", "archive"); err != nil {
		t.Fatal(err)
	}
	if f, err := openProgramFile(dir, "archive", programMaxSize); err == nil {
		_ = f.Close()
		t.Fatal("accepted symlink")
	}
}
