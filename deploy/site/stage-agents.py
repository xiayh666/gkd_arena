"""Prepare or stage the two signed vehicle Agent releases without any private key."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tarfile

from publish import ROOT, digest, replace, require

MANIFEST = Path(__file__).with_name("agent.json")
ARCHES = ("amd64", "arm64")
LIMIT = 24 << 20


def metadata(path):
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= LIMIT, "Invalid Agent file")
    return {"size": path.stat().st_size, "sha256": digest(path)}


def inspect(folder):
    releases = {}
    for arch in ARCHES:
        prefix = "arena-agent-linux-" + arch
        release = json.loads((folder / (prefix + ".json")).read_text())
        require(release.keys() == {"version", "arch", "size", "sha256", "signer", "signature"}
                and release["arch"] == arch and re.fullmatch(r"[0-9a-f]{32}", release["signer"])
                and re.fullmatch(r"[0-9a-f]{128}", release["signature"])
                and re.fullmatch(r"(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}", release["version"]),
                "Invalid signed Agent metadata")
        info = metadata(folder / (prefix + ".bin"))
        require(info.items() <= release.items(), "Agent executable differs from release metadata")
        installer = folder / (prefix + ".tar.gz")
        package = metadata(installer)
        with tarfile.open(installer, "r:gz") as bundle:
            files = {"arena-agent", "install.py", "install.sh", "example.json", "arena-agent.service", "README.md"}
            for item in bundle:
                if item.isdir() and item.name == prefix:
                    continue
                require(item.isreg() and not item.issparse() and item.name.startswith(prefix + "/")
                        and item.name[len(prefix)+1:] in files and 0 < item.size <= LIMIT,
                        "Unexpected Agent package content")
                name = item.name[len(prefix)+1:]
                files.remove(name)
                if name == "arena-agent":
                    with bundle.extractfile(item) as f:
                        require(hashlib.file_digest(f, "sha256").hexdigest() == info["sha256"],
                                "Installer and online update use different executables")
            require(not files, "Incomplete installer")
        releases[arch] = {"release": release, "installer": package}
    require(len({(v["release"]["signer"], v["release"]["version"]) for v in releases.values()}) == 1,
            "The two Agent architectures have different versions or signers")
    return releases


def stage(folder, dest):
    manifest = json.loads(MANIFEST.read_text())
    require(inspect(folder) == manifest, "Agent files differ from the reviewed site manifest")
    dest.mkdir(mode=0o700, parents=True, exist_ok=True)
    for arch in ARCHES:
        prefix = "arena-agent-linux-" + arch
        for kind, suffix in [("release", ".bin"), ("installer", ".tar.gz")]:
            data = manifest[arch][kind]
            source = folder / (prefix + suffix)
            target = dest / (prefix + "-" + data["sha256"] + suffix)
            if not target.exists():
                replace(source, target)
                target.chmod(0o600)
            require(metadata(target)["sha256"] == data["sha256"], "Agent staging conflict")
            print("Verified", arch, kind, data["size"])


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--write-manifest", action="store_true", help="Write public metadata on the release workstation")
    args = parser.parse_args()
    if args.write_manifest:
        MANIFEST.write_text(json.dumps(inspect(args.directory), indent=2) + "\n")
    else:
        stage(args.directory, ROOT / "site/web/agents")
