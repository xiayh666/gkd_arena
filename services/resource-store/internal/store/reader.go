package store

import (
	"errors"
	"os"
	"sync"
	"syscall"
)

// Each object is verified once per file identity. Changes to size, metadata
// (including restored timestamps), or inode invalidate the cached result.
type Reader struct {
	Store    *Store
	verified sync.Map // digest -> os.FileInfo
	failures sync.Map // digest -> last invalid file, if any
	locks    [64]sync.Mutex
}

type invalid struct {
	info os.FileInfo
	size int64
}

func unchanged(a, b os.FileInfo) bool {
	return a != nil && b != nil && os.SameFile(a, b) && a.Size() == b.Size() &&
		a.ModTime().Equal(b.ModTime()) &&
		a.Sys().(*syscall.Stat_t).Ctim == b.Sys().(*syscall.Stat_t).Ctim
}

func (r *Reader) Open(id string, size int64) (*os.File, error) {
	if len(id) < 2 {
		return nil, os.ErrInvalid
	}
	lock := &r.locks[(int(id[0])*17+int(id[1]))%len(r.locks)]
	lock.Lock()
	defer lock.Unlock()
	f, info, err := r.Store.Object(id, size)
	if err != nil {
		r.failures.Store(id, invalid{nil, size})
		return nil, err
	}
	if last, ok := r.verified.Load(id); ok && unchanged(info, last.(os.FileInfo)) {
		r.failures.Delete(id)
		return f, nil
	}
	if last, ok := r.failures.Load(id); ok && unchanged(info, last.(invalid).info) {
		f.Close()
		return nil, errors.New("资源对象校验失败 " + id)
	}
	digest, err := hashFile(f)
	if err != nil || digest != id {
		f.Close()
		// Retry a transient I/O error even if the file itself is unchanged.
		if err != nil {
			info = nil
		}
		r.failures.Store(id, invalid{info, size})
		return nil, errors.New("资源对象校验失败 " + id)
	}
	if _, err = f.Seek(0, 0); err != nil {
		f.Close()
		return nil, err
	}
	r.verified.Store(id, info)
	r.failures.Delete(id)
	return f, nil
}

func (r *Reader) FailureCount() int {
	count := 0
	r.failures.Range(func(_, _ any) bool { count++; return true })
	return count
}

// RetryFailures checks only known failures, so repairing an object in place
// does not require reloading the catalog or rehashing the rest of the library.
func (r *Reader) RetryFailures() {
	r.failures.Range(func(key, value any) bool {
		if f, err := r.Open(key.(string), value.(invalid).size); err == nil {
			f.Close()
		}
		return true
	})
}
