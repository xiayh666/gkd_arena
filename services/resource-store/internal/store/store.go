// Package store maintains immutable content and an atomic active catalog.
// Only local commands write. The HTTP process can mount the volume read-only.
package store

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"sort"
	"strings"
	"syscall"
	"time"

	"resource-store/internal/catalog"
)

type Store struct {
	root    *os.Root
	dir     *os.File
	reserve uint64
}
type Revision struct {
	Snapshot  *catalog.Snapshot
	Published time.Time
}
type Library struct {
	Current   *catalog.Snapshot
	Revisions map[string]Revision
	Objects   map[string]int64
	Bytes     int64
}
type Result struct {
	Revision    string `json:"revision"`
	Copied      int    `json:"copied"`
	CopiedBytes int64  `json:"copied_bytes"`
	Reused      int    `json:"reused"`
}

func Open(path string, reserve uint64) (*Store, error) {
	root, err := os.OpenRoot(path)
	if err != nil {
		return nil, err
	}
	dir, err := root.Open(".")
	if err != nil {
		root.Close()
		return nil, err
	}
	for _, folder := range []string{"objects", "revisions"} {
		info, e := root.Lstat(folder)
		if errors.Is(e, fs.ErrNotExist) {
			continue
		}
		if e != nil || !info.IsDir() {
			root.Close()
			dir.Close()
			return nil, fmt.Errorf("无效存储目录 %s", folder)
		}
	}
	return &Store{root, dir, reserve}, nil
}
func (s *Store) Close() { s.dir.Close(); s.root.Close() }

func (s *Store) Object(id string, size int64) (*os.File, os.FileInfo, error) {
	return OpenObject(s.root, id, size)
}

func (s *Store) ActiveInfo() (os.FileInfo, error) {
	info, err := s.root.Lstat("catalog.json")
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return info, err
}

func (s *Store) Load() (*Library, error) {
	library := &Library{Revisions: map[string]Revision{}, Objects: map[string]int64{}}
	add := func(p *catalog.Snapshot, t time.Time) error {
		if _, found := library.Revisions[p.ID]; found {
			return nil
		}
		for hash, size := range p.Objects {
			if known, found := library.Objects[hash]; found {
				if known != size {
					return fmt.Errorf("历史清单对象长度不一致 %s", hash)
				}
			} else {
				library.Objects[hash] = size
				library.Bytes += size
			}
		}
		library.Revisions[p.ID] = Revision{p, t.UTC()}
		return nil
	}
	// Capture the active pointer first. Publishing always saves the outgoing
	// catalog before swapping the pointer.
	active, info, err := ReadCatalog(s.root, "catalog.json")
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	library.Current = active
	entries, err := fs.ReadDir(s.root.FS(), "revisions")
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	for _, entry := range entries {
		id, ok := strings.CutSuffix(entry.Name(), ".json")
		if !ok || !catalog.IsDigest(id) {
			continue
		}
		p, fi, err := ReadCatalog(s.root, "revisions/"+entry.Name())
		if err != nil {
			return nil, err
		}
		if p.ID != id {
			return nil, fmt.Errorf("历史清单摘要不符 %s", id)
		}
		if err = add(p, fi.ModTime()); err != nil {
			return nil, err
		}
	}
	if active != nil {
		if err = add(active, info.ModTime()); err != nil {
			return nil, err
		}
	}
	return library, nil
}

func checkSource(open sourceFile, id string, size int64) error {
	f, _, err := open(id, size)
	if err != nil {
		return err
	}
	defer f.Close()
	actual, err := hashFile(f)
	if err != nil {
		return err
	}
	if actual != id {
		return fmt.Errorf("SHA-256 不匹配 %s", id)
	}
	return nil
}

// Verify reads each distinct object only once, including zero-byte edge files.
func (s *Store) Verify(ctx context.Context, objects map[string]int64) error {
	for id, size := range objects {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := checkSource(s.Object, id, size); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) lock() error {
	if err := syscall.Flock(int(s.dir.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return fmt.Errorf("另一个发布任务正在运行或卷不支持文件锁: %w", err)
	}
	return nil
}
func (s *Store) unlock() { syscall.Flock(int(s.dir.Fd()), syscall.LOCK_UN) }

func (s *Store) saveCatalog(path string, p *catalog.Snapshot) error {
	return atomicWrite(s.root, path, bytes.NewReader(p.Raw), int64(len(p.Raw)), p.ID)
}

func (s *Store) activate(p *catalog.Snapshot) error {
	old, info, err := ReadCatalog(s.root, "catalog.json")
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if old != nil && old.ID == p.ID {
		return nil
	}
	if old != nil {
		if err := s.root.MkdirAll("revisions", 0755); err != nil {
			return err
		}
		archive := "revisions/" + old.ID + ".json"
		existing, _, err := ReadCatalog(s.root, archive)
		switch {
		case errors.Is(err, fs.ErrNotExist):
			if err = s.saveCatalog(archive, old); err != nil {
				return err
			}
			if err = s.root.Chtimes(archive, info.ModTime(), info.ModTime()); err != nil {
				return err
			}
		case err != nil:
			return err
		case existing.ID != old.ID:
			return fmt.Errorf("历史清单校验失败 %s", old.ID)
		}
	}
	return s.saveCatalog("catalog.json", p)
}

func (s *Store) Rollback(ctx context.Context, id string) error {
	if !catalog.IsDigest(id) {
		return fmt.Errorf("请使用完整的清单 SHA-256")
	}
	if err := s.lock(); err != nil {
		return err
	}
	defer s.unlock()
	library, err := s.Load()
	if err != nil {
		return err
	}
	rev, found := library.Revisions[id]
	if !found {
		return errors.New("找不到该清单版本")
	}
	if err = s.Verify(ctx, rev.Snapshot.Objects); err != nil {
		return err
	}
	return s.activate(rev.Snapshot)
}

func (s *Store) Publish(ctx context.Context, source string, dry bool) (Result, error) {
	var result Result
	if err := s.lock(); err != nil {
		return result, err
	}
	defer s.unlock()
	src, err := Open(source, 0)
	if err != nil {
		return result, err
	}
	defer src.Close()
	next, _, err := ReadCatalog(src.root, "catalog.json")
	if err != nil {
		return result, err
	}
	return s.install(ctx, next, src.Object, dry)
}

type sourceFile func(string, int64) (*os.File, os.FileInfo, error)

func (s *Store) install(ctx context.Context, next *catalog.Snapshot, open sourceFile, dry bool) (Result, error) {
	result := Result{Revision: next.ID}
	current, err := s.Load()
	if err != nil {
		return result, err
	}
	var missing []string
	for id, size := range next.Objects {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		if b, exists := current.Objects[id]; exists && b != size {
			return result, fmt.Errorf("已发布对象长度冲突 %s", id)
		}
		if checkSource(s.Object, id, size) == nil {
			result.Reused++
			continue
		}
		if err = checkSource(open, id, size); err != nil {
			return result, fmt.Errorf("源文件无效，取消发布: %w", err)
		}
		missing = append(missing, id)
		result.CopiedBytes += size
	}
	result.Copied = len(missing)
	space, err := s.Space()
	if err != nil {
		return result, err
	}
	need := uint64(result.CopiedBytes) + uint64(len(next.Raw)) + uint64(len(missing)+4)*4096
	if current.Current != nil {
		need += uint64(len(current.Current.Raw))
	}
	if space.Available < need || space.Available-need < space.Reserve {
		return result, fmt.Errorf("空间不足，需要 %d 字节，保留 %d 字节，可用 %d 字节", need, space.Reserve, space.Available)
	}
	if dry {
		return result, nil
	}
	if err = s.root.MkdirAll("objects", 0755); err != nil {
		return result, err
	}
	sort.Strings(missing)
	for _, id := range missing {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		size := next.Objects[id]
		f, _, err := open(id, size)
		if err != nil {
			return result, err
		}
		err = atomicWrite(s.root, "objects/"+id, f, size, id)
		f.Close()
		if err != nil {
			return result, err
		}
	}
	if err = ctx.Err(); err != nil {
		return result, err
	}
	return result, s.activate(next)
}
