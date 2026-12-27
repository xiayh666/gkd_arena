// Release workstation only. No signing material is part of the Agent package.
package main

import (
	"arena-agent/internal/release"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func main() {
	if len(os.Args) < 3 {
		check(errors.New("usage: release init|public|sign|program-sign key [arguments]"))
	}
	path := os.Args[2]
	if os.Args[1] == "init" {
		check(os.MkdirAll(filepath.Dir(path), 0700))
		_, key, err := ed25519.GenerateKey(rand.Reader)
		check(err)
		f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		check(err)
		_, err = f.Write(key.Seed())
		check(err)
		check(f.Close())
		fmt.Println("Created local signing key (0600). Keep a private backup.")
		return
	}
	info, err := os.Lstat(path)
	check(err)
	if !info.Mode().IsRegular() || info.Size() != ed25519.SeedSize || info.Mode().Perm()&0077 != 0 {
		check(errors.New("expected private regular Ed25519 seed, mode 0600"))
	}
	seed, err := os.ReadFile(path)
	check(err)
	key := ed25519.NewKeyFromSeed(seed)
	switch os.Args[1] {
	case "public":
		fmt.Println(hex.EncodeToString(key.Public().(ed25519.PublicKey)))
	case "sign":
		if len(os.Args) != 6 {
			check(errors.New("usage: release sign key arch executable manifest"))
		}
		data, err := os.ReadFile(os.Args[4])
		check(err)
		m := release.Sign(key, os.Args[3], release.Version, data)
		if !m.Verify(key.Public().(ed25519.PublicKey), os.Args[3]) {
			check(errors.New("invalid release"))
		}
		raw, err := json.MarshalIndent(m, "", "  ")
		check(err)
		check(os.WriteFile(os.Args[5], append(raw, '\n'), 0644))
	case "program-sign":
		if len(os.Args) != 8 {
			check(errors.New("usage: release program-sign key id arch version archive manifest"))
		}
		check(signProgram(key, os.Args[3], os.Args[4], os.Args[5], os.Args[6], os.Args[7]))
	default:
		check(errors.New("unknown release command"))
	}
}

// Only issue a sidecar for an existing private archive. Never replace an
// existing file (including the seed, archive or an earlier signed manifest).
func signProgram(key ed25519.PrivateKey, id, arch, version, archivePath, manifestPath string) error {
	info, err := os.Lstat(archivePath)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() < 1 || info.Size() > release.MaxProgramSize {
		return errors.New("invalid program archive")
	}
	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer f.Close()
	m, err := release.SignProgram(key, id, arch, version, f)
	if err != nil {
		return err
	}
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	out, err := os.OpenFile(manifestPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, writeErr := out.Write(append(raw, '\n'))
	if err := errors.Join(writeErr, out.Close()); err != nil {
		_ = os.Remove(manifestPath)
		return err
	}
	return nil
}
