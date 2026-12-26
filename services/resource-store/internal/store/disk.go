package store

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"resource-store/internal/catalog"
)

// All file operations stay rooted in one data volume. No client-supplied
// logical path is used to open a file.
func openFile(root *os.Root, path string) (*os.File, os.FileInfo, error) {
	f, err := root.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		f.Close()
		return nil, nil, fmt.Errorf("需要普通文件 %s", path)
	}
	return f, info, nil
}
func OpenObject(root *os.Root, id string, size int64) (*os.File, os.FileInfo, error) {
	if !catalog.IsDigest(id) {
		return nil, nil, os.ErrInvalid
	}
	f, info, err := openFile(root, "objects/"+id)
	if err != nil {
		return nil, nil, err
	}
	if info.Size() != size {
		f.Close()
		return nil, nil, fmt.Errorf("长度不匹配 %s", id)
	}
	return f, info, nil
}
func ReadCatalog(root *os.Root, path string) (*catalog.Snapshot, os.FileInfo, error) {
	f, info, err := openFile(root, path)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, catalog.MaxBytes+1))
	if err != nil {
		return nil, nil, err
	}
	snapshot, err := catalog.Parse(raw)
	return snapshot, info, err
}

func hashFile(f *os.File) (string, error) {
	h := sha256.New()
	_, err := io.Copy(h, f)
	return hex.EncodeToString(h.Sum(nil)), err
}

// atomicWrite rejects short, overlong or corrupted uploads before rename.
// A crash can only leave an unreferenced staging file.
func atomicWrite(root *os.Root, path string, r io.Reader, size int64, digest string) error {
	dir := filepath.Dir(path)
	tmp := filepath.Join(dir, ".pending-"+digest)
	if err := root.Remove(tmp); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	file, err := root.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return err
	}
	defer root.Remove(tmp)
	defer file.Close()
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(file, h), io.LimitReader(r, size+1))
	if err != nil {
		return err
	}
	if n != size || hex.EncodeToString(h.Sum(nil)) != digest {
		return errors.New("对象长度或 SHA-256 校验失败")
	}
	if err = file.Sync(); err != nil {
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	if err = root.Rename(tmp, path); err != nil {
		return err
	}
	d, err := root.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

type Space struct {
	Total     uint64 `json:"total"`
	Available uint64 `json:"available"`
	Reserve   uint64 `json:"reserve"`
}

func (s *Store) Space() (Space, error) {
	var stat syscall.Statfs_t
	if err := syscall.Fstatfs(int(s.dir.Fd()), &stat); err != nil {
		return Space{}, err
	}
	return Space{uint64(stat.Blocks) * uint64(stat.Bsize), uint64(stat.Bavail) * uint64(stat.Bsize), s.reserve}, nil
}
