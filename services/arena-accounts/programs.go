package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"

	"github.com/pion/datachannel"
)

const (
	programIndexSize = 256 << 10
	programMaxSize   = 320 << 20
)

var (
	privateProgramID        = regexp.MustCompile(`^[a-z][a-z0-9-]{1,63}$`)
	privateProgramDigest    = regexp.MustCompile(`^[0-9a-f]{64}$`)
	privateProgramVersion   = regexp.MustCompile(`^(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}$`)
	privateProgramSigner    = regexp.MustCompile(`^[0-9a-f]{32}$`)
	privateProgramSignature = regexp.MustCompile(`^[0-9a-f]{128}$`)
	errProgramIndex         = errors.New("invalid vehicle program index")
)

type vehicleProgram struct {
	ID        string `json:"id"`
	Arch      string `json:"arch"`
	Version   string `json:"version"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
	Signer    string `json:"signer"`
	Signature string `json:"signature"`
}

type vehicleCatalog struct {
	Schema   int              `json:"schema"`
	Releases []vehicleProgram `json:"releases"`
}

func (p vehicleProgram) filename() string {
	return p.ID + "-" + p.Arch + "-" + p.SHA256 + ".tar.gz"
}

// encoding/json normally accepts repeated and case-insensitive struct fields.
// Consume each exact field once so staging and serving agree on the same data.
func decodeProgramObject(data []byte, fields map[string]any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	if start, err := dec.Token(); err != nil || start != json.Delim('{') {
		return errProgramIndex
	}
	for dec.More() {
		key, err := dec.Token()
		name, ok := key.(string)
		if err != nil || !ok || fields[name] == nil || dec.Decode(fields[name]) != nil {
			return errProgramIndex
		}
		delete(fields, name)
	}
	if end, err := dec.Token(); err != nil || end != json.Delim('}') || len(fields) != 0 {
		return errProgramIndex
	}
	return nil
}

func (p *vehicleProgram) UnmarshalJSON(data []byte) error {
	return decodeProgramObject(data, map[string]any{
		"id": &p.ID, "arch": &p.Arch, "version": &p.Version, "size": &p.Size,
		"sha256": &p.SHA256, "signer": &p.Signer, "signature": &p.Signature,
	})
}

func (c *vehicleCatalog) UnmarshalJSON(data []byte) error {
	return decodeProgramObject(data, map[string]any{"schema": &c.Schema, "releases": &c.Releases})
}

// The directory is managed separately from web deployments. Re-read the
// current index per request so an old digest is not a permanent download URL.
func programIndex(dir *os.Root) (vehicleCatalog, error) {
	var index vehicleCatalog
	f, err := openProgramFile(dir, "index.json", programIndexSize)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return vehicleCatalog{Schema: 1, Releases: []vehicleProgram{}}, nil
		}
		return index, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, programIndexSize+1))
	if err != nil || len(data) > programIndexSize || json.Unmarshal(data, &index) != nil ||
		index.Schema != 1 || index.Releases == nil || len(index.Releases) > 256 {
		return index, errProgramIndex
	}
	seen := make(map[[3]string]bool)
	for _, release := range index.Releases {
		key := [3]string{release.ID, release.Arch, release.Version}
		if seen[key] || release.Size < 1 || release.Size > programMaxSize ||
			!privateProgramID.MatchString(release.ID) ||
			(release.Arch != "amd64" && release.Arch != "arm64" && release.Arch != "any") ||
			!privateProgramDigest.MatchString(release.SHA256) ||
			!privateProgramVersion.MatchString(release.Version) ||
			!privateProgramSigner.MatchString(release.Signer) ||
			!privateProgramSignature.MatchString(release.Signature) {
			return index, errProgramIndex
		}
		seen[key] = true
	}
	return index, nil
}

func openProgramFile(dir *os.Root, name string, limit int64) (*os.File, error) {
	info, err := dir.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > limit {
		return nil, errProgramIndex
	}
	file, err := dir.Open(name)
	if err != nil {
		return nil, err
	}
	actual, err := file.Stat()
	if err != nil || !os.SameFile(info, actual) || actual.Size() != info.Size() {
		file.Close()
		return nil, errProgramIndex
	}
	return file, nil
}

func (s *peerSession) sendVehicleProgram(ctx context.Context, ch datachannel.ReadWriteCloserDeadliner, route resourceRoute) {
	indexOnly := route.endpoint == "programs/index.json"
	empty := []byte(`{"schema":1,"releases":[]}`)
	info, err := s.g.web.Lstat("programs")
	if errors.Is(err, os.ErrNotExist) && indexOnly {
		s.send(ctx, ch, bytes.NewReader(empty), int64(len(empty)), false)
		return
	}
	if err != nil || !info.IsDir() {
		_ = writeFrame(ch, resourceReply{Status: 404})
		return
	}
	dir, err := s.g.web.OpenRoot("programs")
	if err != nil {
		_ = writeFrame(ch, resourceReply{Status: 404})
		return
	}
	defer dir.Close()
	index, err := programIndex(dir)
	if err != nil {
		_ = writeFrame(ch, resourceReply{Status: 503})
		return
	}
	if indexOnly {
		data, _ := json.Marshal(index)
		s.send(ctx, ch, bytes.NewReader(data), int64(len(data)), false)
		return
	}
	for _, item := range index.Releases {
		if route.endpoint != "programs/"+item.filename() {
			continue
		}
		file, err := openProgramFile(dir, item.filename(), item.Size)
		if err != nil {
			break
		}
		defer file.Close()
		stat, err := file.Stat()
		if err != nil || stat.Size() != item.Size {
			break
		}
		s.send(ctx, ch, file, item.Size, false)
		return
	}
	_ = writeFrame(ch, resourceReply{Status: 404})
}
