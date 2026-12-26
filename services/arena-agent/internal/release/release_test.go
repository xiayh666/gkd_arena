package release

import (
	"crypto/ed25519"
	"crypto/rand"
	"strings"
	"testing"
)

func TestVersionOrdering(t *testing.T) {
	for _, tc := range []struct {
		candidate, current string
		want               bool
	}{
		{"1.10.0", "1.9.99", true},
		{"2.0.0", "1.999999.999999", true},
		{"0.0.1", "0.0.0", true},
		{"1.2.3", "1.2.3", false},
		{"1.0.1", "1.1.0", false},
		{"1.0", "0.0.1", false},
		{"1.0.01", "1.0.0", false},
		{"1.0.0", "legacy", false},
		{"1.0.0-beta", "0.9.0", false},
		{"1000000.1.1", "1.0.0", false},
	} {
		if got := Newer(tc.candidate, tc.current); got != tc.want {
			t.Errorf("Newer(%q, %q) = %v", tc.candidate, tc.current, got)
		}
	}
}

func TestManifestBindsProductAndReleaseFields(t *testing.T) {
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	for _, arch := range []string{"amd64", "arm64"} {
		original := Sign(private, arch, Version, []byte("test build"))
		if !original.Verify(public, arch) {
			t.Fatal("valid release refused for", arch)
		}
		for name, change := range map[string]func(*Manifest){
			"version":   func(m *Manifest) { m.Version = "9.9.9" },
			"arch":      func(m *Manifest) { m.Arch = "riscv64" },
			"size":      func(m *Manifest) { m.Size++ },
			"digest":    func(m *Manifest) { m.SHA256 = strings.Repeat("0", 64) },
			"signer":    func(m *Manifest) { m.Signer = strings.Repeat("0", 32) },
			"signature": func(m *Manifest) { m.Signature = strings.Repeat("0", 128) },
		} {
			m := original
			change(&m)
			if m.Verify(public, arch) {
				t.Errorf("accepted modified %s for %s", name, arch)
			}
		}
	}
}
