package release

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
)

// Programs have a separate trust root and signature domain from Agent slots.
const MaxProgramSize = 320 << 20

var ProgramID = regexp.MustCompile(`^[a-z][a-z0-9-]{1,63}$`)
var ProgramVersion = versionPattern

type Program struct {
	ID        string `json:"id"`
	Version   string `json:"version"`
	Arch      string `json:"arch"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
	Signer    string `json:"signer"`
	Signature string `json:"signature"`
}

func (p Program) Signed() []byte {
	return []byte(fmt.Sprintf("arena-program/linux/v1\n%s\n%s\n%s\n%d\n%s\n%s\n", p.ID, p.Arch, p.Version, p.Size, p.SHA256, p.Signer))
}

func (p Program) validTarget() bool {
	return ProgramID.MatchString(p.ID) && ProgramVersion.MatchString(p.Version) &&
		(p.Arch == "amd64" || p.Arch == "arm64" || p.Arch == "any") && p.Size > 0 && p.Size <= MaxProgramSize
}

func (p Program) Verify(key ed25519.PublicKey, arch string) bool {
	if len(key) != ed25519.PublicKeySize || !p.validTarget() || (arch != "amd64" && arch != "arm64") ||
		(p.Arch != arch && p.Arch != "any") || p.Signer != Fingerprint(key) ||
		len(p.SHA256) != sha256.Size*2 || strings.ToLower(p.SHA256) != p.SHA256 ||
		len(p.Signature) != ed25519.SignatureSize*2 || strings.ToLower(p.Signature) != p.Signature {
		return false
	}
	if _, err := hex.DecodeString(p.SHA256); err != nil {
		return false
	}
	sig, err := hex.DecodeString(p.Signature)
	return err == nil && ed25519.Verify(key, p.Signed(), sig)
}

func SignProgram(key ed25519.PrivateKey, id, arch, version string, archive io.Reader) (Program, error) {
	h := sha256.New()
	size, err := io.Copy(h, io.LimitReader(archive, MaxProgramSize+1))
	if err != nil {
		return Program{}, err
	}
	p := Program{ID: id, Arch: arch, Version: version, Size: size, SHA256: hex.EncodeToString(h.Sum(nil))}
	if !p.validTarget() || len(key) != ed25519.PrivateKeySize {
		return Program{}, errors.New("invalid program identity, archive size or signing key")
	}
	p.Signer = Fingerprint(key.Public().(ed25519.PublicKey))
	p.Signature = hex.EncodeToString(ed25519.Sign(key, p.Signed()))
	return p, nil
}
