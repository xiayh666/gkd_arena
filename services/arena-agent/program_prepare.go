package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// Local console only. No websocket message can select an account, an
// executable or a destination. Decode the signed archive as the bench user,
// in a fresh directory. Never execute anything from a program package.
const preparedRoot = "/var/lib/arena-prepared"
const programsDir = "/var/lib/arena-agent/programs"

func targetProgram(s string) (string, string, error) {
	id, v, ok := strings.Cut(s, "@")
	if !ok || !programID.MatchString(id) || !programVersion.MatchString(v) {
		return "", "", errors.New("expected program-id@version")
	}
	return id, v, nil
}

// Hand the operator a read-only snapshot owned by the administrator. Even
// if the service is replacing its files, only the exact signed bytes can
// reach the unprivileged extractor. Unlink the snapshot before copying.
func snapshotProgram(dir string, rel programRelease, src io.Reader) (*os.File, error) {
	tmp, err := os.CreateTemp(dir, ".archive-")
	if err != nil {
		return nil, err
	}
	defer tmp.Close()
	reader, err := os.Open(tmp.Name())
	if err != nil {
		_ = os.Remove(tmp.Name())
		return nil, err
	}
	if err := os.Remove(tmp.Name()); err != nil {
		reader.Close()
		return nil, err
	}
	if err := verifyProgramData(rel, src, tmp); err != nil {
		reader.Close()
		return nil, err
	}
	return reader, nil
}

func prepareProgram(cfg config, target, account string) (string, error) {
	if os.Geteuid() != 0 || len(cfg.ProgramUsers) == 0 || cfg.programKey() == nil || !userPattern.MatchString(account) {
		return "", errors.New("preparation requires a local administrator, an authorized program key and a separate non-root local account")
	}
	id, version, err := targetProgram(target)
	if err != nil {
		return "", err
	}
	operator, err := user.Lookup(account)
	if err != nil {
		return "", err
	}
	uid, uerr := strconv.ParseUint(operator.Uid, 10, 32)
	gid, gerr := strconv.ParseUint(operator.Gid, 10, 32)
	if uerr != nil || gerr != nil || uid == 0 || gid == 0 || uid >= 1<<32-1 || gid >= 1<<32-1 {
		return "", errors.New("invalid program recipient")
	}
	for _, login := range cfg.Users {
		u, err := user.Lookup(login)
		if err != nil || u.Uid == operator.Uid {
			return "", errors.New("check SSH accounts and choose a different local program recipient")
		}
	}
	store := &programStore{dir: programsDir, key: cfg.programKey()}
	rel, archive, err := store.openActive(id)
	if err != nil {
		return "", err
	}
	defer archive.Close()
	if rel.Version != version {
		return "", errors.New("requested program is not the selected version")
	}
	if err := os.Mkdir(preparedRoot, 0711); err != nil && !os.IsExist(err) {
		return "", err
	}
	info, err := os.Lstat(preparedRoot)
	if err != nil || !info.IsDir() || info.Sys().(*syscall.Stat_t).Uid != 0 || info.Mode().Perm()&0022 != 0 {
		return "", errors.New("invalid local preparation directory")
	}
	if err := os.Chmod(preparedRoot, 0711); err != nil {
		return "", err
	}
	snapshot, err := snapshotProgram(preparedRoot, rel, archive)
	if err != nil {
		return "", err
	}
	defer snapshot.Close()
	dir, err := os.MkdirTemp(preparedRoot, id+"-"+version+"-")
	if err != nil {
		return "", err
	}
	complete := false
	defer func() {
		if !complete {
			_ = os.RemoveAll(dir)
		}
	}()
	if err := os.Chown(dir, int(uid), int(gid)); err != nil {
		return "", err
	}
	// This is the administrator-installed Agent itself. The child has no
	// supplementary groups, inherited environment or control interface.
	cmd := exec.Command("/usr/local/bin/arena-agent", "--unpack-program")
	cmd.Dir, cmd.Stdin, cmd.Stderr, cmd.Env = dir, snapshot, os.Stderr, []string{}
	cmd.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: uint32(uid), Gid: uint32(gid)}}
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("could not prepare program: %w", err)
	}
	selected, err := store.selection(id)
	if err != nil || selected.Current != version {
		return "", errors.New("selected version changed, check the NUC inventory again")
	}
	complete = true
	return dir, nil
}

func unpackLocalProgram() error {
	if os.Geteuid() == 0 {
		return errors.New("cannot unpack a program as root")
	}
	dir, err := os.Getwd()
	if err != nil || filepath.Dir(dir) != preparedRoot {
		return errors.New("invalid preparation location")
	}
	return unpackPrepared(dir, os.Stdin)
}

func unpackPrepared(dir string, source io.Reader) error {
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 0 {
		return errors.New("preparation requires a new directory")
	}
	return extractProgramReader(dir, source)
}
