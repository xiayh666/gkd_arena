"""On the hosted runner, build a verified diff against the last successful main site."""
import gzip
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from publish import LIMIT, PROGRAMS, REPO, REPO_ID, WORKFLOW, base_id, digest, reference, require, unpack


def api(path, *, output=None):
    command = ["gh", "api", f"repos/{REPO}/actions/{path}"]
    if output:
        with output.open("xb") as stream:
            subprocess.run(command, stdout=stream, stderr=subprocess.DEVNULL, check=True, timeout=45)
        return
    return json.loads(subprocess.check_output(command, timeout=15))


def previous(directory):
    runs = api(f"workflows/{WORKFLOW}/runs?branch=main&status=success&per_page=10")["workflow_runs"]
    for run in runs:
        if (run["workflow_id"] != WORKFLOW or run["event"] not in ("push", "workflow_dispatch")
                or run["head_repository"]["id"] != REPO_ID or run["head_branch"] != "main"):
            continue
        sha = run["head_sha"]
        require(re.fullmatch(r"[0-9a-f]{40}", sha), "Invalid base revision")
        items = api(f"runs/{run['id']}/artifacts")["artifacts"]
        for item in items:
            if item["name"] != f"arena-site-{sha}.tar.gz" or item["expired"]:
                continue
            require(0 < item["size_in_bytes"] <= LIMIT, "Invalid base artifact size")
            archive = directory / "previous.tar.gz"
            api(f"artifacts/{item['id']}/zip", output=archive)
            require(item["digest"] == "sha256:" + digest(archive), "Base artifact checksum mismatch")
            return archive, sha
        break
    return None


def build(old, old_sha, current, patch, directory):
    stage = directory / "prior-site"
    web = unpack(old, stage, old_sha)
    names = sorted([*PROGRAMS, "web/index.html", *("web/" + name for name in web)])
    source, target = directory / "base", directory / "target.tar"
    reference(names, source, stage=stage)
    with gzip.open(current, "rb") as stream, target.open("xb") as output:
        shutil.copyfileobj(stream, output)
    size = target.stat().st_size
    require(0 < size <= LIMIT, "Invalid target size")
    header = json.dumps({"format": 1, "files": names, "base": digest(source), "target": digest(target),
                         "size": size}, separators=(",", ":")).encode() + b"\n"
    require(len(header) <= 65536, "Delta index too large")
    with patch.open("xb") as output:
        output.write(header)
        output.flush()
        subprocess.run(["zstd", "-q", "-12", f"--patch-from={source}", "-c", target],
                       stdout=output, timeout=60, check=True)
    return base_id(stage)


def main(sha):
    require(re.fullmatch(r"[0-9a-f]{40}", sha), "Invalid revision")
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        try:
            prior = previous(folder)
        except (OSError, subprocess.SubprocessError) as error:
            print("Previous release not available from GitHub:", type(error).__name__)
            prior = None
        if not prior:
            print("No retained base. Use the verified web or site artifact.")
            return
        archive = Path(f"arena-site-{sha}.tar.gz")
        patch = Path(f"arena-delta-{sha}.patch")
        base = build(*prior, archive, patch, folder)
        print(f"Changes since {prior[1][:12]}: {patch.stat().st_size} bytes. Full build: {archive.stat().st_size} bytes.")
        if patch.stat().st_size >= archive.stat().st_size:
            print("The patch is larger than the full build. Skipping it.")
            return
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("base=" + base, file=output)


if __name__ == "__main__":
    main(sys.argv[1])
