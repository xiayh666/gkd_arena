"""Publish immutable Arena objects and a version-pinned client catalog."""
import argparse
import hashlib
import json
import shutil
from fnmatch import fnmatchcase
from pathlib import Path
from package_compose import ROOT, inventory
from resource_library import definitions, write_library


def group(path, config):
    if path.suffix not in {".obj", ".glb", ".stl", ".bin"}:
        return None
    for key, info in config.items():
        for pattern in info["sources"]:
            if fnmatchcase(path.as_posix(), pattern.format(version=info["version"])):
                return key
    raise ValueError(f"No resource definition matches {path}")


def publish(root, output, files):
    store = output / "objects"
    store.mkdir(parents=True, exist_ok=True)
    config = definitions(root)
    packages = {key: dict(id=key, name=p["name"], category=p["category"], version=p["version"],
                          requires=p["requires"], files=[]) for key, p in config.items()}
    for path in files:
        key = group(path, config)
        if not key:
            continue
        source = root / path
        with source.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        dest = store / digest
        if not dest.exists():
            temp = dest.with_suffix(".tmp")
            shutil.copyfile(source, temp)
            temp.replace(dest)
        with dest.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise ValueError(f"Invalid object {digest}")
        packages[key]["files"].append(dict(path=str(path), size=source.stat().st_size, sha256=digest))
    entries = [p for p in packages.values() if p["files"]]
    for pack in entries:
        print(pack["id"], len(pack["files"]), sum(f["size"] for f in pack["files"]))
    manifest = output / "arena-install.json"
    temp = manifest.with_suffix(".tmp")
    temp.write_text(json.dumps(dict(schema=1, packages=entries), ensure_ascii=False, indent=2)+"\n")
    write_library(temp, output, root)
    temp.replace(manifest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    publish(ROOT, args.directory, inventory(ROOT))
