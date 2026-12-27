"""Stage a complete set of signed vehicle-program releases without a signing key."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile

from check_programs import MAX_INDEX, MAX_RELEASES, read_metadata, regular_file, validate, validate_index

DEFAULT_DEST = Path.home() / "services/arena/site/web/programs"


def archive_name(release):
    return f"{release['id']}-{release['arch']}-{release['sha256']}.tar.gz"


def inspect(source):
    manifests = sorted(source.glob("*.json"))
    if not manifests or len(manifests) > MAX_RELEASES:
        raise ValueError("Expected signed program manifests or an explicit index.json")
    if source / "index.json" in manifests:
        if len(manifests) != 1:
            raise ValueError("Do not mix index.json and individual release manifests")
        index = validate(manifests[0])
        archives = [source / archive_name(item) for item in index["releases"]]
    else:
        index = validate_index({"schema": 1, "releases": [read_metadata(path) for path in manifests]})
        archives = [path.with_suffix(".tar.gz") for path in manifests]
    if set(archives) != set(source.glob("*.tar.gz")):
        raise ValueError("Program archives and manifests must match")
    return index, archives


@contextmanager
def atomic_output(target):
    if target.is_symlink() or (target.exists() and not target.is_file()):
        raise ValueError(f"Invalid program target: {target.name}")
    stream = tempfile.NamedTemporaryFile(dir=target.parent, prefix=".program-", delete=False)
    try:
        with stream:
            os.fchmod(stream.fileno(), 0o600)
            yield stream
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(stream.name, target)
    finally:
        Path(stream.name).unlink(missing_ok=True)


def verify(stream, release):
    stream.seek(0)
    if (os.fstat(stream.fileno()).st_size != release["size"]
            or hashlib.file_digest(stream, "sha256").hexdigest() != release["sha256"]):
        raise ValueError("Program archive does not match signed metadata")


def stage(source: Path, destination: Path):
    for folder in (source, destination):
        if folder.is_symlink() or any(parent.is_symlink() for parent in folder.parents):
            raise ValueError("Program directories cannot contain symbolic links")
    index, archives = inspect(source)
    encoded = (json.dumps(index, separators=(",", ":")) + "\n").encode()
    if len(encoded) > MAX_INDEX:
        raise ValueError("Program index too large")
    destination.mkdir(mode=0o700, parents=True, exist_ok=True)
    destination.chmod(0o700)
    for release, archive in zip(index["releases"], archives, strict=True):
        target = destination / archive_name(release)
        with regular_file(archive, release["size"]) as payload:
            if target.exists() or target.is_symlink():
                verify(payload, release)
                with regular_file(target, release["size"]) as existing:
                    verify(existing, release)
                    os.fchmod(existing.fileno(), 0o600)
            else:
                with atomic_output(target) as temporary:
                    shutil.copyfileobj(payload, temporary, length=1 << 20)
                    verify(temporary, release)
    # The gateway authorizes downloads against this file on every request.
    # A failed batch can leave verified archives, but none become newly visible.
    with atomic_output(destination / "index.json") as temporary:
        temporary.write(encoded)
    print(f"Staged {len(index['releases'])} private program releases")


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Signed .json + .tar.gz pairs or a complete indexed snapshot")
    parser.add_argument("--destination", type=Path, default=DEFAULT_DEST)
    args = parser.parse_args()
    stage(args.directory, args.destination)
