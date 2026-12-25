"""Publish immutable Arena objects and a version-pinned client catalog."""
import argparse
import hashlib
import json
import shutil
from pathlib import Path
from package_compose import ROOT, inventory

PACKS = {
    "world": ("普通场地", "场地", "1.0.2", []),
    "devices": ("设备模型库", "设备", "1", []),
    "heavy": ("Heavy", "机器人", "1.0.7", ["devices"]),
    "infantry": ("Infantry", "机器人", "1.0.3", ["devices"]),
    "heavy-legacy": ("Heavy", "机器人", "1.0.6", ["devices"]),
    "variants": ("导入模型与装配方案", "机器人", "1", []),
    "obstacles": ("避障实验", "实验", "2", []),
}


def group(path):
    if path.suffix not in {".obj", ".glb", ".stl", ".bin"}:
        return None
    if "experiments" in path.parts:
        return "obstacles"
    if "simulation" in path.parts or "worlds" in path.parts:
        return "world"
    if "devices" in path.parts:
        return "devices"
    if "assembly27" in path.parts or path.name.startswith("heavy"):
        return "heavy-legacy" if "1.0.6" in str(path) else "heavy"
    if "infantry" in path.parts or path.name.startswith("infantry"):
        return "infantry"
    return "variants"


def publish(root, output, files):
    store = output / "objects"
    store.mkdir(parents=True, exist_ok=True)
    packages = {key: dict(id=key, name=name, category=category, version=version,
                          requires=deps, files=[]) for key, (name, category, version, deps) in PACKS.items()}
    for path in files:
        key = group(path)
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
    manifest = output / "catalog.json"
    temp = manifest.with_suffix(".tmp")
    temp.write_text(json.dumps(dict(schema=1, packages=entries), ensure_ascii=False, indent=2)+"\n")
    temp.replace(manifest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    publish(ROOT, args.directory, inventory(ROOT))
