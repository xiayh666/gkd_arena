#!/usr/bin/env python3
"""Build an offline Linux distribution. Only --data opts in to a catalog snapshot."""
import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tarfile
import tempfile
import time

ROOT = Path(__file__).resolve().parent
PREFIX = "resource-store"
RUNTIME = b'''FROM scratch
COPY image/%s /resource-store
USER 1000:1000
EXPOSE 8090
ENTRYPOINT ["/resource-store"]
CMD ["serve","-listen",":8090","-data","/data"]
'''


def member(name, size=0, mode=0o644, folder=False, mtime=None):
    entry = tarfile.TarInfo(f"{PREFIX}/{name}".rstrip("/"))
    entry.mtime = int(time.time()) if mtime is None else mtime
    entry.size = size
    entry.mode = mode
    if folder:
        entry.type = tarfile.DIRTYPE
    return entry


class CheckedReader:
    def __init__(self, stream):
        self.stream = stream
        self.digest = hashlib.sha256()

    def read(self, length):
        data = self.stream.read(length)
        self.digest.update(data)
        return data


def add_snapshot(archive, root):
    manifest = root / "catalog.json"
    if manifest.is_symlink() or (root / "objects").is_symlink():
        raise ValueError("resource store must use regular files and directories")
    with manifest.open("rb") as stream:
        published = os.fstat(stream.fileno()).st_mtime
        raw = stream.read(32 * 1024 * 1024 + 1)
    subprocess.run(["go", "run", "-buildvcs=false", ".", "verify", "-data", str(root)],
                   cwd=ROOT, check=True)
    if manifest.read_bytes() != raw:
        raise ValueError("catalog changed during verification, please retry")
    objects = {item["sha256"]: item["size"] for p in json.loads(raw)["packages"]
               for item in p["files"]}
    archive.addfile(member("store/catalog.json", len(raw), mtime=published), io.BytesIO(raw))
    archive.addfile(member("store/objects", mode=0o755, folder=True))
    for digest, size in sorted(objects.items()):
        if not re.fullmatch("[a-f0-9]{64}", digest):
            raise ValueError("invalid object name")
        path = root / "objects" / digest
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size != size:
                raise ValueError(f"invalid file {digest}")
            source = CheckedReader(stream)
            archive.addfile(member("store/objects/" + digest, size), source)
            if source.digest.hexdigest() != digest:
                raise ValueError(f"object changed during packaging {digest}")
    print(f"Included {len(objects)} current objects, {sum(objects.values())} bytes")


def build(args):
    out = args.output.absolute()
    checksum = out.with_name(out.name + ".sha256")
    if out.exists() or checksum.exists():
        raise FileExistsError(f"refusing to overwrite {out} or its checksum")
    if not re.fullmatch("[a-zA-Z0-9._+-]{1,100}", args.version):
        raise ValueError("invalid release version")
    web = ROOT / "web"
    if not (web / "node_modules/.bin/vite").is_file():
        subprocess.run(["npm", "ci", "--no-audit", "--no-fund"], cwd=web, check=True)
    subprocess.run(["npm", "run", "build"], cwd=web, check=True)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as work:
        binary = Path(work) / "resource-store"
        subprocess.run(["go", "build", "-buildvcs=false", "-trimpath", "-ldflags",
                        f"-s -w -X main.version={args.version}", "-o", str(binary), "."],
                       cwd=ROOT, check=True, env=dict(os.environ, CGO_ENABLED="0",
                                                     GOOS="linux", GOARCH=args.arch))
        tmp = Path(work) / "bundle.tar.gz"
        program = binary.read_bytes()
        digest = hashlib.sha256(program).hexdigest()
        # Use one immutable local image for both roles. A stale admin image
        # from a previous release must never be selected after an upgrade.
        compose = (ROOT / "compose.yaml").read_text()
        if compose.count("  build: .\n") != 1:
            raise ValueError("unexpected Compose build definition")
        compose = compose.replace("  build: .\n", "  build: .\n"
                                  f"  image: resource-store:{digest}\n  pull_policy: never\n")
        with tmp.open("wb") as output, gzip.GzipFile(fileobj=output, mode="wb", filename="",
                                                    compresslevel=5, mtime=0) as gz, \
                tarfile.open(fileobj=gz, mode="w|") as archive:
            for directory in ("", "store", "inbox", "image", "systemd"):
                archive.addfile(member(directory, mode=0o755, folder=True))
            for name, data, mode in (
                ("resource-store", program, 0o755),
                ("compose.yaml", compose.encode(), 0o644),
                ("README.md", (ROOT / "README.md").read_bytes(), 0o644),
                ("systemd/README.md", (ROOT / "systemd/README.md").read_bytes(), 0o644),
                ("systemd/resource-store.service", (ROOT / "systemd/resource-store.service").read_bytes(), 0o644),
                ("Dockerfile", RUNTIME % digest.encode(), 0o644),
                (".dockerignore", f"**\n!image/\nimage/*\n!image/{digest}\n".encode(), 0o644),
                ("VERSION", (args.version + " linux/" + args.arch + "\n").encode(), 0o644),
            ):
                archive.addfile(member(name, len(data), mode), io.BytesIO(data))
            # BuildKit can otherwise reuse a previous same-size file if its
            # timestamp matches. The hard link costs no additional file data.
            link = member("image/" + digest, mode=0o755)
            link.type = tarfile.LNKTYPE
            link.linkname = PREFIX + "/resource-store"
            archive.addfile(link)
            if args.data:
                add_snapshot(archive, args.data.resolve())
        with tmp.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        os.link(tmp, out)
        with checksum.open("x") as f:
            f.write(f"{digest}  {out.name}\n")
    print(out, out.stat().st_size, "bytes")
    print(checksum)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--arch", choices=["amd64", "arm64"], default="amd64")
    parser.add_argument("--version", default="dev")
    parser.add_argument("--data", type=Path, help="include the current catalog and referenced objects only")
    build(parser.parse_args())
