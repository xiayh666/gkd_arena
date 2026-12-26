"""Install prebuilt simulation workers from private staging, outside public routes."""
from pathlib import Path
import argparse
import json
import os

from publish import ROOT, digest, replace, require, worker_files


def stage_workers(folder, dest):
    manifest = json.loads(Path(__file__).with_name("simulation.json").read_text())
    require(json.loads((folder / "controllers.json").read_text()) == manifest["controllers"],
            "Wrong browser controller versions")
    dest.mkdir(parents=True, exist_ok=True, mode=0o700)
    for name, expected in worker_files(manifest):
        source = folder / (name.removesuffix("-" + expected + ".js") + ".js")
        require(source.is_file() and not source.is_symlink() and digest(source) == expected,
                "Wrong browser worker digest")
        target = dest / name
        if target.exists():
            require(not target.is_symlink() and digest(target) == expected, "Conflicting worker")
        else:
            source.chmod(0o600)
            replace(source, target)
        print("Verified", name.removesuffix("-" + expected + ".js"))


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    stage_workers(args.directory, ROOT / "site/web/engines")
