package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestPrepareRequiresOneVersionAndANewDirectory(t *testing.T) {
	for _, input := range []string{"", "heavy", "@1.0.0", "../heavy@1.0.0", "heavy@1", "heavy@01.0.0", "heavy@1.0.0@2.0.0"} {
		if _, _, err := targetProgram(input); err == nil {
			t.Fatal("accepted ambiguous target")
		}
	}
	if id, version, err := targetProgram("heavy-left@1.0.0"); err != nil || id != "heavy-left" || version != "1.0.0" {
		t.Fatal("explicit program identity rejected")
	}
	dir := t.TempDir()
	data := testArchive(t, "fixture/contents", "a regular file")
	p := testProgramRelease(t, testKey(t), data)
	if _, err := snapshotProgram(dir, p, bytes.NewReader(data[1:])); !errors.Is(err, errProgramMismatch) {
		t.Fatal("snapshot accepted changed content")
	}
	source, err := snapshotProgram(dir, p, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	if _, err := source.Write([]byte("changed")); err == nil {
		t.Fatal("writable snapshot")
	}
	if err := unpackPrepared(dir, source); err != nil {
		t.Fatal(err)
	}
	if err := unpackPrepared(dir, bytes.NewReader(data)); err == nil {
		t.Fatal("overwrote a previous preparation")
	}
	if body, err := os.ReadFile(filepath.Join(dir, "fixture", "contents")); err != nil || string(body) != "a regular file" {
		t.Fatal("damaged prepared contents")
	}
}
