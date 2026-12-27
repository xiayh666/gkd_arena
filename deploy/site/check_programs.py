"""Validate the private vehicle-program index without opening payloads."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import stat

MAX_INDEX = 256 << 10
MAX_RELEASES = 256
MAX_ARCHIVE = 320 << 20
ARCHES = {"amd64", "arm64", "any"}
ID = re.compile(r"[a-z][a-z0-9-]{1,63}")
VERSION = re.compile(r"(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}")
FIELDS = {"id", "arch", "version", "size", "sha256", "signer", "signature"}


@contextmanager
def regular_file(path: Path, limit: int):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Expected a regular file: {path.name}")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
            raise ValueError(f"Invalid file or size: {path.name}")
        yield stream


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate field in program metadata")
        result[key] = value
    return result


def read_metadata(path: Path):
    with regular_file(path, MAX_INDEX) as stream:
        data = stream.read(MAX_INDEX + 1)
    if len(data) > MAX_INDEX:
        raise ValueError("Program metadata too large")
    return json.loads(data.decode("utf-8"), object_pairs_hook=_pairs)


def validate_index(value) -> dict:
    if (not isinstance(value, dict) or set(value) != {"schema", "releases"}
            or type(value["schema"]) is not int or value["schema"] != 1):
        raise ValueError("Invalid programs index")
    releases = value["releases"]
    if not isinstance(releases, list) or len(releases) > MAX_RELEASES:
        raise ValueError("Invalid program releases")
    seen = set()
    for release in releases:
        if not isinstance(release, dict) or set(release) != FIELDS:
            raise ValueError("Invalid program release fields")
        if not all(isinstance(release[k], str) for k in FIELDS - {"size"}):
            raise ValueError("Invalid program release values")
        rid, arch, version = release["id"], release["arch"], release["version"]
        if not ID.fullmatch(rid) or arch not in ARCHES or not VERSION.fullmatch(version):
            raise ValueError("Invalid program release identity")
        key = (rid, arch, version)
        if key in seen:
            raise ValueError("Duplicate program release")
        seen.add(key)
        if type(release["size"]) is not int or not 0 < release["size"] <= MAX_ARCHIVE:
            raise ValueError("Invalid program release size")
        for field, length in (("sha256", 64), ("signer", 32), ("signature", 128)):
            if not re.fullmatch(r"[0-9a-f]{%d}" % length, release[field]):
                raise ValueError(f"Invalid program release {field}")
    return value


def validate(path: Path) -> dict:
    return validate_index(read_metadata(path))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", nargs="?", type=Path, default=Path(__file__).with_name("vehicle-programs.example.json"))
    args = parser.parse_args()
    validate(args.path)
    print(f"Validated program index: {args.path}")
