package main

import (
	"archive/tar"
	"arena-agent/internal/release"
	"bufio"
	"bytes"
	"compress/gzip"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type installedProgram struct {
	programRelease
	InstalledAt string `json:"installedAt"`
	Active      bool   `json:"active"`
	Previous    bool   `json:"previous"`
	Path        string `json:"-"`
}

type programStore struct {
	dir string
	key ed25519.PublicKey
	mu  sync.Mutex
}

// The previous activation is part of the same atomic record as the current
// one. A newly installed version never changes either pointer.
type programSelection struct {
	Current  string `json:"current"`
	Previous string `json:"previous,omitempty"`
}

const (
	programArchiveName   = "program.tar.gz"
	maxInstalledPrograms = 256
	maxProgramEntries    = 1024
)

var errProgramMismatch = errors.New("program digest mismatch")

func (s *programStore) root(id, version string) string { return filepath.Join(s.dir, id, version) }
func (s *programStore) activePath(id string) string    { return filepath.Join(s.dir, id, "active") }
func (s *programStore) metadata(id, version string) string {
	return filepath.Join(s.root(id, version), "program.json")
}

// Only allow literal directory entries below the private systemd state
// directory. A symlink is never a program, a version or a selection.
func programDirectory(path string, create bool) error {
	if create {
		if err := os.Mkdir(path, 0700); err != nil && !os.IsExist(err) {
			return err
		}
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode().Perm()&0022 != 0 {
		return errors.New("unsafe program directory")
	}
	return nil
}

func (s *programStore) checkID(id string, create bool) error {
	if !programID.MatchString(id) {
		return errors.New("invalid program ID")
	}
	if err := programDirectory(s.dir, create); err != nil {
		return err
	}
	return programDirectory(filepath.Join(s.dir, id), create)
}

func (s *programStore) load(id, version string) (installedProgram, error) {
	var p installedProgram
	if !programVersion.MatchString(version) || s.checkID(id, false) != nil ||
		programDirectory(s.root(id, version), false) != nil {
		return p, errors.New("invalid program location")
	}
	data, err := readRegularNoFollow(s.metadata(id, version), 2048)
	if err != nil || !parse(data, &p) || p.ID != id || p.Version != version ||
		!p.verify(s.key) {
		return installedProgram{}, errors.New("invalid installed program")
	}
	if _, err := time.Parse(time.RFC3339, p.InstalledAt); err != nil {
		return installedProgram{}, errors.New("invalid program timestamp")
	}
	p.Path = s.root(id, version)
	return p, nil
}

func (s *programStore) selection(id string) (programSelection, error) {
	var selected programSelection
	if err := s.checkID(id, false); err != nil {
		return selected, err
	}
	data, err := readRegularNoFollow(s.activePath(id), 256)
	if os.IsNotExist(err) {
		return selected, nil
	}
	if err != nil || !parse(data, &selected) || !programVersion.MatchString(selected.Current) ||
		selected.Current == selected.Previous || selected.Previous != "" && !programVersion.MatchString(selected.Previous) {
		return programSelection{}, errors.New("invalid program selection")
	}
	return selected, nil
}

func (s *programStore) list() ([]installedProgram, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.listLocked()
}

func (s *programStore) listLocked() ([]installedProgram, error) {
	if err := programDirectory(s.dir, false); err != nil {
		if os.IsNotExist(err) {
			return []installedProgram{}, nil
		}
		return nil, err
	}
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	result := []installedProgram{}
	for _, name := range entries {
		id := name.Name()
		if !name.IsDir() || !programID.MatchString(id) {
			continue
		}
		selected, err := s.selection(id)
		if err != nil {
			return nil, err
		}
		versions, err := os.ReadDir(filepath.Join(s.dir, id))
		if err != nil {
			return nil, err
		}
		for _, v := range versions {
			if !v.IsDir() || !programVersion.MatchString(v.Name()) {
				continue
			}
			p, err := s.load(id, v.Name())
			if err != nil {
				continue
			}
			p.Active = p.Version == selected.Current
			p.Previous = p.Version == selected.Previous
			if len(result) >= maxInstalledPrograms {
				return nil, errors.New("program inventory exceeds capacity")
			}
			result = append(result, p)
		}
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].ID == result[j].ID {
			return release.Newer(result[j].Version, result[i].Version)
		}
		return result[i].ID < result[j].ID
	})
	return result, nil
}

func (s *programStore) install(rel programRelease, archive []byte) (installedProgram, error) {
	return s.installFrom(rel, bytes.NewReader(archive))
}

// Copy and hash once into the private staging directory. Extraction consumes
// the verified descriptor, never a re-opened upload or browser-provided path.
func (s *programStore) installFrom(rel programRelease, source io.ReadSeeker) (installedProgram, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !rel.verify(s.key) {
		return installedProgram{}, errors.New("untrusted program release")
	}
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return installedProgram{}, err
	}
	if err := s.checkID(rel.ID, true); err != nil {
		return installedProgram{}, err
	}
	destination := s.root(rel.ID, rel.Version)
	if _, err := os.Lstat(destination); !os.IsNotExist(err) {
		return installedProgram{}, errors.New("program version already installed")
	}
	items, err := s.listLocked()
	if err != nil {
		return installedProgram{}, err
	}
	if len(items) >= maxInstalledPrograms {
		return installedProgram{}, errors.New("program inventory full")
	}
	parent := filepath.Dir(destination)
	staging, err := os.MkdirTemp(parent, ".staging-")
	if err != nil {
		return installedProgram{}, err
	}
	defer os.RemoveAll(staging)
	archive, err := os.OpenFile(filepath.Join(staging, programArchiveName), os.O_RDWR|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return installedProgram{}, err
	}
	defer archive.Close()
	if err := verifyProgramData(rel, source, archive); err != nil {
		return installedProgram{}, err
	}
	if _, err := archive.Seek(0, io.SeekStart); err != nil {
		return installedProgram{}, err
	}
	if err := extractProgramReader(staging, archive); err != nil {
		return installedProgram{}, err
	}
	if archive.Sync() != nil || archive.Close() != nil {
		return installedProgram{}, errors.New("could not persist program archive")
	}
	p := installedProgram{programRelease: rel, InstalledAt: time.Now().UTC().Format(time.RFC3339), Path: destination}
	data, err := json.Marshal(p)
	if err != nil {
		return installedProgram{}, err
	}
	if err := replace(filepath.Join(staging, "program.json"), data); err != nil {
		return installedProgram{}, err
	}
	if err := os.Rename(staging, destination); err != nil {
		return installedProgram{}, err
	}
	if err := syncDirectory(parent); err != nil {
		return installedProgram{}, err
	}
	return p, nil
}

func verifyProgramData(rel programRelease, source io.Reader, dst io.Writer) error {
	digest := sha256.New()
	n, err := io.Copy(io.MultiWriter(dst, digest), io.LimitReader(source, rel.Size+1))
	if err != nil {
		return err
	}
	if n != rel.Size || hex.EncodeToString(digest.Sum(nil)) != rel.SHA256 {
		return errProgramMismatch
	}
	return nil
}

func (s *programStore) openVersion(id, version string) (programRelease, *os.File, error) {
	p, err := s.load(id, version)
	if err != nil {
		return programRelease{}, nil, err
	}
	archive, err := os.OpenFile(filepath.Join(p.Path, programArchiveName), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return programRelease{}, nil, errors.New("program archive unavailable")
	}
	info, err := archive.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != p.Size ||
		verifyProgramData(p.programRelease, archive, io.Discard) != nil {
		_ = archive.Close()
		return programRelease{}, nil, errors.New("invalid program archive")
	}
	if _, err := archive.Seek(0, io.SeekStart); err != nil {
		_ = archive.Close()
		return programRelease{}, nil, err
	}
	return p.programRelease, archive, nil
}

// The caller owns the read-only descriptor. Never run the installed files.
func (s *programStore) openActive(id string) (programRelease, *os.File, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	selected, err := s.selection(id)
	if err != nil || selected.Current == "" {
		return programRelease{}, nil, errors.New("no active program")
	}
	return s.openVersion(id, selected.Current)
}

func (s *programStore) activate(id, version string) error {
	return s.selectVersion(id, version, false)
}

func (s *programStore) rollback(id, target string) error {
	return s.selectVersion(id, target, true)
}

func (s *programStore) selectVersion(id, target string, rollback bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !programVersion.MatchString(target) || s.checkID(id, false) != nil {
		return errors.New("invalid program location")
	}
	selected, err := s.selection(id)
	if err != nil {
		// Explicit activation can repair a symlink only after verifying the
		// target archive. replace atomically replaces the directory entry.
		if info, statErr := os.Lstat(s.activePath(id)); statErr != nil || info.Mode()&os.ModeSymlink == 0 || rollback {
			return err
		}
		selected = programSelection{}
	}
	if rollback && selected.Previous != target {
		return errors.New("invalid or stale program selection")
	}
	_, archive, err := s.openVersion(id, target)
	if err != nil {
		return err
	}
	if err := archive.Close(); err != nil {
		return err
	}
	if selected.Current == target {
		return nil
	}
	data, err := json.Marshal(programSelection{Current: target, Previous: selected.Current})
	if err != nil {
		return err
	}
	return replace(s.activePath(id), append(data, '\n'))
}

func safeArchivePath(name string) bool {
	return name != "" && name != "." && filepath.IsLocal(name) && filepath.Clean(name) == name &&
		!strings.ContainsAny(name, "\\\x00\r\n")
}

// GNU tar adds a leading "./" and directory trailing slashes. Normalize
// those two conventions only. Never clean an invalid name into a valid one.
func programEntryPath(h *tar.Header) (string, error) {
	name := strings.TrimPrefix(h.Name, "./")
	if h.Typeflag == tar.TypeDir {
		if h.Name == "." || h.Name == "./" {
			return ".", nil
		}
		name = strings.TrimSuffix(name, "/")
	}
	top, _, _ := strings.Cut(name, "/")
	if !safeArchivePath(name) || top == "program.json" || top == programArchiveName {
		return "", errors.New("invalid program archive path")
	}
	return name, nil
}

func extractProgramReader(dst string, source io.Reader) error {
	if err := programDirectory(dst, false); err != nil {
		return err
	}
	root, err := os.OpenRoot(dst)
	if err != nil {
		return err
	}
	defer root.Close()
	compressed := bufio.NewReader(source)
	gz, err := gzip.NewReader(compressed)
	if err != nil {
		return err
	}
	defer gz.Close()
	gz.Multistream(false)
	// Count all tar bytes, including padding, PAX metadata and headers, in
	// addition to the independent limit on extracted file contents.
	raw := &io.LimitedReader{R: gz, N: maxProgramArchive + (2 << 20)}
	tr := tar.NewReader(raw)
	var total int64
	seen := make(map[string]bool)
	for {
		before := raw.N
		h, err := tr.Next()
		if err == io.EOF {
			if before-raw.N < 1024 || total == 0 {
				return errors.New("incomplete or empty program archive")
			}
			break
		}
		if err != nil {
			return err
		}
		name, err := programEntryPath(h)
		if err != nil {
			return err
		}
		if seen[name] || len(seen) >= maxProgramEntries || h.Size < 0 || h.Size > maxProgramArchive-total ||
			h.Linkname != "" {
			return errors.New("invalid program archive entry")
		}
		seen[name] = true
		switch h.Typeflag {
		case tar.TypeDir:
			if h.Size != 0 {
				return errors.New("invalid directory entry")
			}
			if err := root.MkdirAll(name, 0700); err != nil {
				return err
			}
		case tar.TypeReg, tar.TypeRegA:
			if err := root.MkdirAll(filepath.Dir(name), 0700); err != nil {
				return err
			}
			mode := os.FileMode(0600) | os.FileMode(h.Mode)&0100
			f, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
			if err != nil {
				return err
			}
			_, err = io.CopyN(f, tr, h.Size)
			if err == nil {
				err = f.Sync()
			}
			closeErr := f.Close()
			if err != nil {
				return err
			}
			if closeErr != nil {
				return closeErr
			}
			total += h.Size
		default:
			return errors.New("unsupported program archive entry")
		}
	}
	// Drain to gzip EOF to verify the footer. Reject another tar payload,
	// a second gzip member or arbitrary bytes after this signed archive.
	padding, err := io.ReadAll(io.LimitReader(raw, (64<<10)+1))
	if err != nil || raw.N == 0 || len(padding) > 64<<10 || len(padding)%512 != 0 ||
		len(bytes.Trim(padding, "\x00")) != 0 {
		return errors.New("invalid program archive trailer")
	}
	if _, err := compressed.Peek(1); err != io.EOF {
		return errors.New("unexpected data after program archive")
	}
	return nil
}

// Called by the single worker at startup, before any transfers are admitted.
// Only remove regular uploads in the store and staging directories or metadata
// temporaries directly in an ID directory. Never walk an installed version.
func (s *programStore) cleanStaging() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := programDirectory(s.dir, false); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	root, err := os.OpenRoot(s.dir)
	if err != nil {
		return err
	}
	defer root.Close()
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if ownedProgramTemp(entry, ".upload-", 0600) {
			if err := root.Remove(name); err != nil {
				return err
			}
			continue
		}
		if !entry.IsDir() || !programID.MatchString(name) ||
			programDirectory(filepath.Join(s.dir, name), false) != nil {
			continue
		}
		children, err := fs.ReadDir(root.FS(), name)
		if err != nil {
			return err
		}
		for _, child := range children {
			path := filepath.Join(name, child.Name())
			switch {
			case ownedProgramTemp(child, ".meta-", 0600):
				if err := root.Remove(path); err != nil {
					return err
				}
			case ownedProgramTemp(child, ".staging-", os.ModeDir|0700):
				if err := root.RemoveAll(path); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// os.CreateTemp and os.MkdirTemp use a decimal uint32 suffix. Preserve
// unrelated entries, including links, even if they have a similar prefix.
func ownedProgramTemp(entry os.DirEntry, prefix string, mode os.FileMode) bool {
	suffix, ok := strings.CutPrefix(entry.Name(), prefix)
	if !ok || entry.Type() != mode.Type() {
		return false
	}
	n, err := strconv.ParseUint(suffix, 10, 32)
	if err != nil || strconv.FormatUint(n, 10) != suffix {
		return false
	}
	info, err := entry.Info()
	if err != nil || info.Mode() != mode {
		return false
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(stat.Uid) == os.Geteuid()
}
