"""Assemble the application-only site archive on a GitHub-hosted runner."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import tarfile
import tempfile

from publish import PROGRAMS, assets, digest, unpack, worker_files

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def package(web, binaries, revision, output, web_output=None):
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("Expected a full Git revision")
    if (ROOT / "frontend/src/simulation/generated").exists():
        raise ValueError("Package only in a clean checkout without private builds")
    with tempfile.TemporaryDirectory() as temp:
        base = Path(temp)
        files = {name: binaries / name for name in PROGRAMS}
        for path in web.rglob("*"):
            if path.is_dir() and not path.is_symlink():
                continue
            name = path.relative_to(web).as_posix()
            if path.is_symlink() or not path.is_file() or not (name == "index.html" or assets.fullmatch(name)):
                raise ValueError(f"Unexpected web file: {name}")
            files["web/" + name] = path
        # Only revision metadata may go to GitHub. Require the public login
        # assets to be completely independent of the private simulation.
        files["simulation.json"] = HERE / "simulation.json"
        hashes = json.loads(files["simulation.json"].read_text())
        private = b"".join(p.read_bytes() for key, p in files.items() if key.startswith("web/site-app/"))
        public = b"".join(p.read_bytes() for key, p in files.items() if key.startswith("web/site-ui/"))
        for _, checksum in worker_files(hashes):
            if checksum.encode() not in private or checksum.encode() in public:
                raise ValueError("Invalid site worker references")
        html = files["web/index.html"].read_text()
        if html.count("</head>") != 1 or "<!--arena-session-->" not in html:
            raise ValueError("Unexpected site entry")
        files["web/index.html"] = base / "index.html"
        files["web/index.html"].write_text(html.replace(
            "</head>", f'<meta name="arena-revision" content="{revision}"></head>'))
        files["REVISION"] = base / "REVISION"
        files["REVISION"].write_text(revision + "\n")
        files["catalog.sha256"] = base / "catalog.sha256"
        files["catalog.sha256"].write_text(hashlib.sha256((ROOT / "deploy/resources/catalog.json").read_bytes()).hexdigest())
        write_archive(output, files)
        unpack(output, base / "verify", revision)
        if web_output is not None:
            programs = {key: digest(files.pop(key)) for key in PROGRAMS}
            files["programs.json"] = base / "programs.json"
            files["programs.json"].write_text(json.dumps(programs, sort_keys=True))
            write_archive(web_output, files)
            unpack(web_output, base / "verify-web", revision, web_only=True)


def write_archive(output, files):
    with tarfile.open(output, "w:gz", format=tarfile.USTAR_FORMAT, compresslevel=5) as archive:
        for name, path in sorted(files.items()):
            if path.is_symlink() or not path.is_file():
                raise ValueError(f"Missing application file: {name}")
            info = tarfile.TarInfo(name)
            info.size = path.stat().st_size
            with path.open("rb") as stream:
                archive.addfile(info, stream)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("revision")
    parser.add_argument("--web", type=Path, default=Path("bundle/site"))
    parser.add_argument("--bin", type=Path, default=Path("bundle/bin"))
    args = parser.parse_args()
    package(args.web, args.bin, args.revision, Path(f"arena-site-{args.revision}.tar.gz"),
            Path(f"arena-web-{args.revision}.tar.gz"))
