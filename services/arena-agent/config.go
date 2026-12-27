package main

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/crypto/ssh"
)

type shortcut struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Command string `json:"command"`
}

type config struct {
	Listen           string     `json:"listen"`
	Certificate      string     `json:"certificate"`
	PrivateKey       string     `json:"privateKey"`
	BehindTLS        bool       `json:"behindTLS"`
	Origins          []string   `json:"origins"`
	Users            []string   `json:"users"`
	HeavyLeftUsers   []string   `json:"heavyLeftUsers,omitempty"`
	ProgramUsers     []string   `json:"programUsers,omitempty"`
	ProgramPublicKey string     `json:"programPublicKey,omitempty"`
	SSHPort          int        `json:"sshPort"`
	HostPublicKey    string     `json:"hostPublicKey"`
	Buses            []string   `json:"buses"`
	Shortcuts        []shortcut `json:"shortcuts"`
}

var busPattern = regexp.MustCompile(`^(v?can|slcan)[0-9]{1,4}$`)
var userPattern = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$`)
var shortcutID = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,47}$`)

func validOrigin(value string) bool {
	u, err := url.Parse(value)
	if err != nil || u.User != nil || u.Hostname() == "" || value != u.Scheme+"://"+u.Host || strings.Contains(u.Host, "*") {
		return false
	}
	host := u.Hostname()
	return u.Scheme == "https" || (u.Scheme == "http" && (host == "localhost" || net.ParseIP(host).IsLoopback()))
}

func unique(values []string, validate func(string) bool) bool {
	seen := map[string]bool{}
	for _, v := range values {
		if !validate(v) || seen[v] {
			return false
		}
		seen[v] = true
	}
	return true
}

func (c config) programKey() ed25519.PublicKey {
	raw, err := hex.DecodeString(c.ProgramPublicKey)
	if err != nil || len(raw) != ed25519.PublicKeySize || c.ProgramPublicKey != hex.EncodeToString(raw) || strings.Trim(c.ProgramPublicKey, "0") == "" {
		return nil
	}
	return ed25519.PublicKey(raw)
}

func (c config) validate() error {
	host, port, err := net.SplitHostPort(c.Listen)
	n, e := strconv.Atoi(port)
	if err != nil || e != nil || n < 1 || n > 65535 {
		return errors.New("listen must specify an address and port")
	}
	if c.BehindTLS {
		if !net.ParseIP(host).IsLoopback() || c.Certificate != "" || c.PrivateKey != "" {
			return errors.New("a TLS proxy requires a loopback listener and no TLS files")
		}
	} else if c.Certificate == "" || c.PrivateKey == "" {
		return errors.New("certificate and privateKey are required")
	}
	if len(c.Origins) == 0 || !unique(c.Origins, validOrigin) {
		return errors.New("set exact trusted HTTPS origins (HTTP is for loopback development only)")
	}
	if len(c.Users) == 0 || !unique(c.Users, func(u string) bool { return u != "root" && userPattern.MatchString(u) }) {
		return errors.New("allow at least one non-root SSH user")
	}
	if !unique(c.HeavyLeftUsers, func(u string) bool { return slices.Contains(c.Users, u) }) {
		return errors.New("heavyLeftUsers must be a unique subset of users")
	}
	if !unique(c.ProgramUsers, func(u string) bool { return slices.Contains(c.Users, u) }) {
		return errors.New("programUsers must be a unique subset of users")
	}
	if (len(c.ProgramUsers) > 0 || c.ProgramPublicKey != "") && c.programKey() == nil {
		return errors.New("programPublicKey must be a pinned Ed25519 public key (64 lowercase hex digits)")
	}
	if c.ProgramPublicKey != "" && c.ProgramPublicKey == trustedKey {
		return errors.New("program signing and Agent updates require separate keys")
	}
	if c.SSHPort < 1 || c.SSHPort > 65535 || c.HostPublicKey == "" {
		return errors.New("invalid local SSH port or missing public host key")
	}
	if len(c.Buses) > 8 || !unique(c.Buses, busPattern.MatchString) {
		return errors.New("invalid CAN interfaces")
	}
	ids := map[string]bool{}
	if len(c.Shortcuts) > 32 {
		return errors.New("too many shortcuts")
	}
	for i, s := range c.Shortcuts {
		if !shortcutID.MatchString(s.ID) || ids[s.ID] || strings.TrimSpace(s.Name) == "" || len(s.Name) > 96 ||
			strings.TrimSpace(s.Command) == "" || len(s.Command) > 1024 || strings.ContainsAny(s.Command, "\x00\r\n") {
			return fmt.Errorf("invalid shortcut at index %d", i)
		}
		ids[s.ID] = true
	}
	return nil
}

func readConfig(filename string) (config, ssh.PublicKey, error) {
	var c config
	f, err := os.Open(filename)
	if err != nil {
		return c, nil, err
	}
	defer f.Close()
	dec := json.NewDecoder(io.LimitReader(f, 128*1024))
	dec.DisallowUnknownFields()
	if dec.Decode(&c) != nil || dec.Decode(new(any)) != io.EOF {
		return c, nil, errors.New("invalid agent configuration")
	}
	if err = c.validate(); err != nil {
		return c, nil, err
	}
	raw, err := os.ReadFile(c.HostPublicKey)
	if err != nil {
		return c, nil, err
	}
	key, _, _, rest, err := ssh.ParseAuthorizedKey(raw)
	if err != nil || len(strings.TrimSpace(string(rest))) != 0 {
		return c, nil, errors.New("expected a single SSH server public key")
	}
	return c, key, nil
}
