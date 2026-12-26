#!/bin/sh
# Build a self-contained Linux release without any runtime or operator files.
set -eu
cd "$(dirname "$0")"
dest="${ARENA_AGENT_OUT:-../../target/arena-agent}"
mkdir -p "$dest"
dest="$(cd "$dest" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
flags="-s -w"
if [ -n "${ARENA_AGENT_SIGNING_KEY:-}" ]; then
    public="$(go run ./cmd/release public "$ARENA_AGENT_SIGNING_KEY")"
    flags="$flags -X main.trustedKey=$public"
else
    echo 'No signing key configured. Building manual-install packages without online updates.' >&2
fi
if [ "$#" -eq 0 ]; then set -- amd64 arm64; fi
for arch do
    case "$arch" in amd64|arm64) ;; *) echo 'Supported Linux targets: amd64 arm64' >&2; exit 2 ;; esac
    name="arena-agent-linux-$arch"
    pkg="$work/$name"
    mkdir "$pkg"
    CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -mod=readonly -buildvcs=false -trimpath -ldflags="$flags" -o "$pkg/arena-agent" .
    if [ -n "${ARENA_AGENT_SIGNING_KEY:-}" ]; then
        go run ./cmd/release sign "$ARENA_AGENT_SIGNING_KEY" "$arch" "$pkg/arena-agent" "$work/$name.json"
        cp "$pkg/arena-agent" "$work/$name.bin"
        mv "$work/$name.bin" "$work/$name.json" "$dest/"
    fi
    cp README.md install.py install.sh arena-agent.service example.json "$pkg/"
    chmod 755 "$pkg/arena-agent" "$pkg/install.sh"
    chmod 644 "$pkg/README.md" "$pkg/arena-agent.service" "$pkg/example.json" "$pkg/install.py"
    tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -C "$work" -czf "$work/$name.tar.gz" "$name"
    mv "$work/$name.tar.gz" "$dest/$name.tar.gz"
    (cd "$dest"; sha256sum "$name.tar.gz" > "$name.tar.gz.sha256")
    printf '%s\n' "$dest/$name.tar.gz"
done
