"""Package the exported Arena simulator and web build, without a checkout or local credentials."""
import argparse
import gzip
import hashlib
import io
from pathlib import Path
import re
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PORTABLE = Path("deploy/portable")
WEB = Path("frontend/dist")
REQUIRED = (
    Path("deploy/resources/README.md"), Path("deploy/resources/bootstrap.py"), Path("deploy/resources/client.py"), Path("deploy/resources/catalog.json"),
    Path("compose.yaml"), WEB / "index.html",
    WEB / "assets/robots/heavy-teaching-1.0.7.glb", WEB / "assets/robots/heavy-1.0.7.glb",
    Path("assets/robots/assembly27/1.0.7/model/Heavy.proto"),
    Path("assets/robots/infantry/model/Infantry.proto"),
    Path("assets/simulation/infantry/1.0.2/worlds/ordinary.wbt"),
    *(PORTABLE / file for file in (
        "arena-runtime", "catalog.sql.gz", "nginx.conf", "README.md")),
    *(Path("deploy/simulation") / file for file in (
        "Dockerfile", ".dockerignore", "runtime.tar.gz", "seccomp.json", "NOTICE")),
    *(Path("deploy/native") / file for file in (
        "arena-webots", "gkd-heavyctrl", "gkd-roboctrl", "fixtures/telemetry.py",
        "heavy-config.json", "infantry-config.json", "observe_can.py",
        "assembly27.json", "infantry.json", "platform.json")),
)
TREES = {
    Path("assets/robots/assembly27/1.0.6"): {".proto", ".obj", ".json"},
    Path("assets/robots/assembly27/1.0.7"): {".proto", ".obj", ".json"},
    Path("assets/robots/infantry"): {".proto", ".json"},
    Path("assets/simulation"): {".proto", ".json", ".obj", ".stl", ".wbt"},
    WEB / "assets": {".js", ".css", ".bin", ".glb", ".json", ".webp", ".stl", ".png", ".jpg"},
    WEB / "experiments/obstacles-v2": {".bin", ".json"},
}


def inventory(root):
    files = set(REQUIRED)
    for folder, extensions in TREES.items():
        for path in (root / folder).rglob("*"):
            rel = path.relative_to(root)
            if path.suffix not in extensions or any(s.startswith(".") for s in rel.parts):
                continue
            if path.name.startswith(("heavy-step-review", "heavy-1.0.3", "heavy-1.0.4",
                                     "heavy-1.0.5", "assembly27.","assembly27-")):
                continue
            files.add(rel)
    for name in re.findall(r'(?:href|src)="/(assets/[^"]+)"', (root / WEB / "index.html").read_text()):
        if WEB / name not in files:
            raise ValueError(f"Missing web entry {name}")
    for rel in sorted(files):
        path = root / rel
        if path.resolve() != path or not path.is_file() or (rel in REQUIRED and not path.stat().st_size):
            raise ValueError(f"Expected nonempty regular file without links: {rel}")
    return sorted(files)


def portable_json(path):
    # Historical CAD and simulation metadata records absolute locations on the authoring PC.
    data = path.read_bytes()
    data = re.sub(rb'"/home/[^"]*/tools/navigation"', b'"/arena/tools/navigation"', data)
    data = re.sub(rb'"/(?:home|tmp)/[^"]*/([^/"]+)"', rb'"\1"', data)
    return data


def package(root, output, software_only=False):
    files = inventory(root)
    if software_only:
        import json
        manifest = json.loads((root/"deploy/resources/catalog.json").read_text())
        entries = {Path(f["path"]): f for p in manifest["packages"] for f in p["files"]}
        expected = {f for f in files if f.suffix in {".obj",".stl",".glb",".bin"}}
        if set(entries) != expected:
            raise ValueError("Resource manifest is out of date")
        for rel, item in entries.items():
            with (root/rel).open("rb") as stream:
                if hashlib.file_digest(stream,"sha256").hexdigest() != item["sha256"]:
                    raise ValueError(f"Changed resource: {rel}")
        files = [f for f in files if f not in entries]
    with gzip.open(root / PORTABLE / "catalog.sql.gz") as stream:
        sql = stream.read()
        if re.search(rb"(/home/|/\.runtime/|api[_-]?key|password|join[_-]?key|secret|token)", sql, re.I):
            raise ValueError("Database payload contains private markers")
        if b"arena_catalog" not in sql:
            raise ValueError("Missing Arena database schema")
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        staged = Path(temp) / "bundle.tar.gz"
        with tarfile.open(staged, "w:gz", compresslevel=1) as archive:
            for rel in files:
                source = root / rel
                dest = Path("gkd-arena") / rel
                info = archive.gettarinfo(str(source), str(dest))
                info.uid = info.gid = 0
                info.uname = info.gname = ""
                info.mode = 0o755 if rel.name in ("arena-runtime", "arena-webots", "gkd-roboctrl", "gkd-heavyctrl") else 0o644
                if rel.suffix == ".json" and rel.parts[0] == "assets":
                    data = portable_json(source)
                    info.size = len(data)
                    archive.addfile(info, io.BytesIO(data))
                else:
                    with source.open("rb") as stream:
                        archive.addfile(info, stream)
                if rel == PORTABLE / "README.md":
                    readme = info.replace(name="gkd-arena/README.md", deep=False)
                    with source.open("rb") as stream:
                        archive.addfile(readme, stream)
        # Link only the finished archive and never replace a previous delivery.
        output.hardlink_to(staged)
    with output.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    print(f"{digest}  {output.name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--software-only", action="store_true", help="omit downloadable meshes and previews")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Destination already exists")
    package(ROOT, args.output, args.software_only)
