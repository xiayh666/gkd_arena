package store

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"resource-store/internal/catalog"
)

func openStore(t *testing.T, root string, reserve uint64) *Store {
	t.Helper()
	s, err := Open(root, reserve)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func write(t *testing.T, dir, name, v string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(v), 0644); err != nil {
		t.Fatal(err)
	}
}

func pack(version string) catalog.Package {
	return catalog.Package{ID: "example", Name: "示例", Version: version, Category: "测试"}
}

func active(t *testing.T, s *Store) *Library {
	t.Helper()
	l, err := s.Load()
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func TestPublishRollbackAndRepair(t *testing.T) {
	ctx := t.Context()
	inbox, src, target := t.TempDir(), t.TempDir(), t.TempDir()
	publisher := openStore(t, src, 0)
	dest := openStore(t, target, 0)
	write(t, inbox, "a", "first")
	write(t, inbox, "b", "first")
	write(t, inbox, "empty", "")
	write(t, inbox, ".hidden", "local")
	first, err := publisher.Add(ctx, inbox, pack("1"), false)
	if err != nil || first.Copied != 2 || first.CopiedBytes != 5 || active(t, publisher).Current.Files != 3 {
		t.Fatal(first, err)
	}
	dry, err := dest.Publish(ctx, src, true)
	if err != nil || dry != first {
		t.Fatal(dry, err)
	}
	files, err := os.ReadDir(target)
	if err != nil || len(files) > 0 {
		t.Fatal("dry run changed files", err)
	}
	if _, err = dest.Publish(ctx, src, false); err != nil {
		t.Fatal(err)
	}
	if _, err = publisher.Add(ctx, inbox, pack("1"), false); err == nil {
		t.Fatal("version reuse accepted")
	}
	write(t, inbox, "a", "second")
	second, err := publisher.Add(ctx, inbox, pack("2"), false)
	if err != nil || second.Copied != 1 || second.Reused != 2 {
		t.Fatal(second, err)
	}
	hash := catalog.Digest([]byte("second"))
	write(t, src, "objects/"+hash, "broken")
	if _, err = dest.Publish(ctx, src, false); err == nil || active(t, dest).Current.ID != first.Revision {
		t.Fatal("invalid update replaced catalog")
	}
	write(t, src, "objects/"+hash, "second")
	result, err := dest.Publish(ctx, src, false)
	if err != nil || result != second || len(active(t, dest).Revisions) != 2 {
		t.Fatal(result, err)
	}
	if err = dest.Rollback(ctx, first.Revision); err != nil {
		t.Fatal(err)
	}
	l := active(t, dest)
	if l.Current.ID != first.Revision || len(l.Objects) != 3 || l.Bytes != 11 {
		t.Fatal("rollback lost history")
	}
	write(t, target, "objects/"+hash, "broken")
	if err = dest.Verify(ctx, l.Current.Objects); err != nil {
		t.Fatal(err)
	}
	if err = dest.Verify(ctx, l.Objects); err == nil {
		t.Fatal("verify missed corrupt history")
	}
	if err = dest.Rollback(ctx, second.Revision); err == nil || active(t, dest).Current.ID != first.Revision {
		t.Fatal("accepted broken rollback")
	}
	result, err = dest.Publish(ctx, src, false)
	if err != nil || result.Copied != 1 {
		t.Fatal("repair", result, err)
	}
	if err = dest.Verify(ctx, active(t, dest).Objects); err != nil {
		t.Fatal(err)
	}
	result, err = dest.Publish(ctx, src, false)
	if err != nil || result.Copied != 0 || result.Reused != 3 {
		t.Fatal("publish is not idempotent", result, err)
	}
}

func TestWriteGuards(t *testing.T) {
	ctx := t.Context()
	src, root := t.TempDir(), t.TempDir()
	write(t, src, "asset", "data")
	s := openStore(t, root, 0)
	if _, err := openStore(t, root, ^uint64(0)).Add(ctx, src, pack("1"), false); err == nil {
		t.Fatal("ignored disk reserve")
	}
	other := openStore(t, root, 0)
	if err := s.lock(); err != nil {
		t.Fatal(err)
	}
	_, err := other.Add(ctx, src, pack("1"), false)
	s.unlock()
	if err == nil {
		t.Fatal("second writer acquired lock")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err = s.Add(cancelled, src, pack("1"), false); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err = s.Add(ctx, root, pack("1"), false); err == nil {
		t.Fatal("recursive copy accepted")
	}
	if err = os.Symlink(filepath.Join(src, "asset"), filepath.Join(src, "link")); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Add(ctx, src, pack("1"), false); err == nil {
		t.Fatal("symlink accepted")
	}
	if err = os.Remove(filepath.Join(src, "link")); err != nil {
		t.Fatal(err)
	}
	write(t, src, "file.pem", "sample")
	if _, err = s.Add(ctx, src, pack("1"), false); err == nil {
		t.Fatal("private file accepted")
	}
	if active(t, s).Current != nil {
		t.Fatal("failed import changed catalog")
	}
}

func TestReaderDetectsTamperAndRepair(t *testing.T) {
	dir, src := t.TempDir(), t.TempDir()
	s := openStore(t, dir, 0)
	write(t, src, "x", "abc")
	if _, err := s.Add(t.Context(), src, pack("1"), false); err != nil {
		t.Fatal(err)
	}
	id := catalog.Digest([]byte("abc"))
	r := Reader{Store: s}
	f, err := r.Open(id, 3)
	if err != nil {
		t.Fatal(err)
	}
	stat, err := f.Stat()
	f.Close()
	if err != nil {
		t.Fatal(err)
	}
	write(t, dir, "objects/"+id, "bad")
	if err = s.root.Chtimes("objects/"+id, stat.ModTime(), stat.ModTime()); err != nil {
		t.Fatal(err)
	}
	if _, err = r.Open(id, 3); err == nil || r.FailureCount() != 1 {
		t.Fatal("stale file accepted")
	}
	r.RetryFailures()
	if r.FailureCount() != 1 {
		t.Fatal("still broken")
	}
	write(t, dir, "objects/"+id, "abc")
	r.RetryFailures()
	if r.FailureCount() != 0 {
		t.Fatal("failed to recover")
	}
}
