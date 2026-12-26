// Package release describes the only artifact accepted by the online updater.
// The signature binds the product, target, version, size and exact executable.
package release

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var Version = "1.1.0"

const MaxSize = 24 << 20

type Manifest struct {
	Version   string `json:"version"`
	Arch      string `json:"arch"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
	Signer    string `json:"signer"`
	Signature string `json:"signature"`
}

var versionPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$`)

func rank(s string) int64 {
	if !versionPattern.MatchString(s) {
		return -1
	}
	var n int64
	for _, field := range strings.Split(s, ".") {
		part, _ := strconv.ParseInt(field, 10, 64)
		n = n*1000000 + part
	}
	return n
}
func Newer(candidate, current string) bool {
	return rank(current) >= 0 && rank(candidate) > rank(current)
}
func Fingerprint(key ed25519.PublicKey) string {
	digest := sha256.Sum256(key)
	return hex.EncodeToString(digest[:16])
}
func (m Manifest) signed() []byte {
	return []byte(fmt.Sprintf("arena-agent/linux/v1\n%s\n%s\n%d\n%s\n%s\n", m.Arch, m.Version, m.Size, m.SHA256, m.Signer))
}
func Sign(key ed25519.PrivateKey, arch, version string, binary []byte) Manifest {
	sum := sha256.Sum256(binary)
	m := Manifest{Version: version, Arch: arch, Size: int64(len(binary)), SHA256: hex.EncodeToString(sum[:]), Signer: Fingerprint(key.Public().(ed25519.PublicKey))}
	m.Signature = hex.EncodeToString(ed25519.Sign(key, m.signed()))
	return m
}
func (m Manifest) Verify(key ed25519.PublicKey, arch string) bool {
	if len(key) != ed25519.PublicKeySize || m.Signer != Fingerprint(key) || m.Arch != arch ||
		(arch != "amd64" && arch != "arm64") || rank(m.Version) < 0 || m.Size < 1 || m.Size > MaxSize ||
		len(m.Signature) != ed25519.SignatureSize*2 || len(m.SHA256) != sha256.Size*2 {
		return false
	}
	if _, err := hex.DecodeString(m.SHA256); err != nil {
		return false
	}
	sig, err := hex.DecodeString(m.Signature)
	return err == nil && ed25519.Verify(key, m.signed(), sig)
}
