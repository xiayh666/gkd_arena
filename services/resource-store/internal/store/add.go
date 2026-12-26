package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"strings"

	"resource-store/internal/catalog"
)

// Add snapshots a curated directory under a package-specific prefix.
// It preserves all other packages in the active catalog.
func (s *Store) Add(ctx context.Context, source string, p catalog.Package, dry bool) (Result, error) {
	var result Result
	if err := s.lock(); err != nil {
		return result, err
	}
	defer s.unlock()
	dir, err := os.OpenRoot(source)
	if err != nil {
		return result, err
	}
	defer dir.Close()
	root, err := s.dir.Stat()
	if err != nil {
		return result, err
	}
	files := map[string]string{}
	if p.Requires == nil {
		p.Requires = []string{}
	}
	p.Files = nil
	err = fs.WalkDir(dir.FS(), ".", func(name string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if name != "." && strings.HasPrefix(d.Name(), ".") {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			info, err := d.Info()
			if err != nil {
				return err
			}
			if os.SameFile(info, root) {
				return errors.New("导入目录不能包含服务数据目录")
			}
			return nil
		}
		if d.Type()&os.ModeSymlink != 0 {
			return fmt.Errorf("拒绝符号链接 %q", name)
		}
		switch strings.ToLower(path.Ext(name)) {
		case ".pem", ".p12", ".pfx", ".key", ".env":
			return fmt.Errorf("请移除私有文件 %q", name)
		}
		f, info, err := openFile(dir, name)
		if err != nil {
			return err
		}
		defer f.Close()
		digest, err := hashFile(f)
		if err != nil {
			return err
		}
		files[digest] = name
		p.Files = append(p.Files, catalog.File{Path: p.ID + "/" + name, Size: info.Size(), SHA256: digest})
		return nil
	})
	if err != nil {
		return result, err
	}
	current, _, err := ReadCatalog(s.root, "catalog.json")
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return result, err
	}
	next := catalog.Catalog{Schema: 1}
	if current != nil {
		next = current.Catalog
		if i, ok := current.Index[p.ID]; ok {
			if current.Packages[i].Version == p.Version {
				return result, errors.New("同名包已存在，请指定新的版本号")
			}
			next.Packages[i] = p
		} else {
			next.Packages = append(next.Packages, p)
		}
	} else {
		next.Packages = []catalog.Package{p}
	}
	raw, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return result, err
	}
	snap, err := catalog.Parse(append(raw, '\n'))
	if err != nil {
		return result, err
	}
	return s.install(ctx, snap, func(hash string, _ int64) (*os.File, os.FileInfo, error) {
		name, ok := files[hash]
		if !ok {
			return nil, nil, fmt.Errorf("现有对象损坏，请先修复 %s", hash)
		}
		return openFile(dir, name)
	}, dry)
}
