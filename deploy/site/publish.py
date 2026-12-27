"""Restricted SSH command. Installed separately from the application it updates."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import fcntl
import hashlib
from http.client import HTTPSConnection, HTTPException
import json
import os
from pathlib import Path
import re
import resource
import select
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

REPO = "xiayh666/gkd_arena"
REPO_ID = 1510582161
WORKFLOW = 467553081
ROOT = Path.home() / "services/arena"
ORIGIN = "https://arena.xiayh.com.cn"
LIMIT = 64 * 1024 * 1024
PROGRAMS = {"arena-runtime": "app/deploy/portable/arena-runtime", "arena-accounts": "bin/arena-accounts"}
INDEX = "site/web/index.html"
RUNTIME_HEALTH = "http://127.0.0.1:17980/api/v1/health"
assets = re.compile(r"site-(?:app|ui)/(?!arena-)[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*-[a-zA-Z0-9_-]{8}\.(?:js|css)")
digest_re = re.compile(r"[a-f0-9]{64}")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def worker_files(manifest):
    workers = manifest["workers"]
    require(set(workers) == {"mujoco", "navigation", "planner"}, "Missing browser workers")
    for name, checksum in workers.items():
        require(digest_re.fullmatch(checksum), "Invalid worker digest")
        yield f"arena-{name}-{checksum}.js", checksum


def unpack(archive, stage, sha, *, web_only=False, raw=False):
    require(archive.stat().st_size <= LIMIT, "Release is too large")
    required = {"web/index.html", "REVISION", "simulation.json", "catalog.sha256"}
    required.update({"programs.json"} if web_only else PROGRAMS)
    stage.mkdir()
    seen = set()
    total = 0
    with tarfile.open(archive, "r:" if raw else "r:gz") as bundle:
        for item in bundle:
            name = item.name
            web = name.startswith("web/") and assets.fullmatch(name[4:])
            require(item.isreg() and not item.issparse() and name not in seen and (name in required or web),
                    "Unexpected application archive member")
            total += item.size
            max_size = LIMIT if name in PROGRAMS else 4 * 1024 * 1024 if web else 64 * 1024
            require(0 < item.size <= max_size and total <= 2 * LIMIT and len(seen) < 512, "Invalid release size")
            seen.add(name)
            target = stage / name
            target.parent.mkdir(exist_ok=True, parents=True)
            with bundle.extractfile(item) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output)
            if name in PROGRAMS:
                with target.open("rb") as stream:
                    require(stream.read(6) == b"\x7fELF\x02\x01", "Expected a Linux x86-64 executable")
                target.chmod(0o755)
    require(required <= seen and (stage / "REVISION").read_text().strip() == sha, "Incomplete or wrong release")
    if web_only:
        expected = json.loads((stage / "programs.json").read_text())
        require(isinstance(expected, dict) and expected.keys() == PROGRAMS.keys()
                and all(isinstance(h, str) and digest_re.fullmatch(h) for h in expected.values()),
                "Invalid program manifest")
    html = (stage / "web/index.html").read_text()
    require(f'name="arena-revision" content="{sha}"' in html, "Wrong site entry")
    links = re.findall(r'(?:src|href)="/(site-[^"]+)"', html)
    require(any(p.startswith("site-ui/") and p.endswith(".js") for p in links)
            and any(p.startswith("site-app/Workspace-") for p in links)
            and all("web/" + p in seen for p in links), "Missing web entry dependencies")
    return sorted(name[4:] for name in seen if name.startswith("web/") and name != "web/index.html")


def github(path):
    url = f"https://api.github.com/repos/{REPO}/{path}"
    for attempt in range(3):
        try:
            req = Request(url, headers={"Accept": "application/vnd.github+json", "Cache-Control": "no-cache",
                                        "User-Agent": "Arena-site-delivery"})
            with urlopen(req, timeout=12) as resp:
                return json.load(resp)
        except (OSError, ValueError) as exc:
            if attempt == 2:
                raise RuntimeError("GitHub metadata unavailable") from exc
            time.sleep(2)


def verify(run, artifact, sha, checksum, *, kind="site"):
    # The SSH key only transports a published Actions artifact. It cannot
    # authorize an arbitrary executable, pull request, tag or old revision.
    a = github(f"actions/artifacts/{artifact}")
    meta = a["workflow_run"]
    extension = "patch" if kind == "delta" else "tar.gz"
    require(kind in ("site", "web", "delta") and a["id"] == artifact
            and a["name"] == f"arena-{kind}-{sha}.{extension}" and not a["expired"]
            and a["digest"] == "sha256:" + checksum and meta["id"] == run
            and meta["repository_id"] == meta["head_repository_id"] == REPO_ID
            and meta["head_sha"] == sha and meta["head_branch"] == "main", "Unverified artifact")
    workflow = github(f"actions/runs/{run}")
    require(workflow["workflow_id"] == WORKFLOW and workflow["path"] == ".github/workflows/arena.yml"
            and workflow["head_sha"] == sha and workflow["head_branch"] == "main"
            and workflow["event"] in ("push", "workflow_dispatch")
            and workflow["status"] == "in_progress", "Wrong workflow or event")
    jobs = github(f"actions/runs/{run}/jobs?filter=latest&per_page=50")["jobs"]
    passed = {job["name"] for job in jobs if job["conclusion"] == "success" and job["head_sha"] == sha}
    require({"frontend", "backend", "resources", "services", "deliver"} <= passed, "CI gates incomplete")
    require(github("git/ref/heads/main")["object"]["sha"] == sha, "A newer main revision exists")


def base_id(root=None):
    # The SHA of index.html covers the live revision and its asset references.
    files = [root / name if root else ROOT / path for name, path in sorted(PROGRAMS.items())]
    files.append(root / "web/index.html" if root else ROOT / INDEX)
    return hashlib.sha256("".join(digest(p) for p in files).encode()).hexdigest()


def reference(names, destination, *, stage=None):
    # Only application files that were present in the public Actions build.
    # Never use directories, private resources, service state or SSH files.
    require(isinstance(names, list) and 0 < len(names) <= 512 and names == sorted(set(names))
            and {*PROGRAMS, "web/index.html"} <= set(names), "Invalid reference file list")
    with destination.open("xb") as output:
        for name in names:
            if name in PROGRAMS:
                target = ROOT / PROGRAMS[name]
            else:
                require(name == "web/index.html" or name.startswith("web/") and assets.fullmatch(name[4:]),
                        "Unexpected reference file")
                target = ROOT / "site" / name
            if stage:
                target = stage / name
            require(target.is_file() and not target.is_symlink() and output.tell() + target.stat().st_size <= LIMIT,
                    "Missing or invalid reference file")
            with target.open("rb") as source:
                shutil.copyfileobj(source, output)


def restore_delta(artifact, folder):
    # Verify the GitHub artifact BEFORE parsing the patch or invoking zstd.
    # Bound disk, memory and time even for malformed or incomplete input.
    reference_file = folder / "previous"
    result = folder / "site.tar"
    with artifact.open("rb", buffering=0) as stream:
        header = stream.readline(65536)
        require(header.endswith(b"\n"), "Missing delta header")
        meta = json.loads(header)
        require(meta["format"] == 1 and 0 < meta["size"] <= LIMIT
                and digest_re.fullmatch(meta["base"]) and digest_re.fullmatch(meta["target"]),
                "Invalid delta metadata")
        reference(meta["files"], reference_file)
        require(digest(reference_file) == meta["base"], "Installed files changed since the base revision")

        def file_limit():
            resource.setrlimit(resource.RLIMIT_FSIZE, (meta["size"], meta["size"]))

        with result.open("xb") as output:
            subprocess.run(["zstd", "-dq", "-M64MB", f"--patch-from={reference_file}", "-c"],
                           stdin=stream, stdout=output, timeout=30, check=True,
                           preexec_fn=file_limit, stderr=subprocess.DEVNULL)
    require(result.stat().st_size == meta["size"] and digest(result) == meta["target"],
            "Reconstructed site does not match the verified release")
    print(f"Restored verified site ({meta['size']} bytes) from local files and delta", flush=True)
    return result


def replace(source, target):
    # Never overwrite a running executable or expose a partially written file.
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
        pending = Path(tmp.name)
    try:
        shutil.copy2(source, pending)
        pending.replace(target)
    finally:
        pending.unlink(missing_ok=True)


def restart(name):
    if name == "arena-accounts":
        cmd = ["systemctl", "--user", "restart", "arena-site-accounts.service"]
    else:
        # A new inode must be mounted by Docker. Leave the postgres container,
        # its volumes and the standalone Resource Store untouched.
        compose = f"{ROOT}/bin/compose up -d --no-build --pull never --no-deps --force-recreate " \
                  "--wait --wait-timeout 100 arena resources web"
        cmd = ["systemd-run", "--user", "--wait", "--pipe", "--quiet", "/usr/bin/newgrp",
               "docker", "-c", compose]
    subprocess.run(cmd, timeout=200, check=True, stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if name == "arena-runtime":
        wait_for_runtime()


def wait_for_runtime(timeout=60):
    # Compose checks the static installer. The API only starts listening after
    # opening the database and verifying each registered model on disk.
    started = time.monotonic()
    deadline = started + timeout
    reason = "timeout"
    while (remaining := deadline - time.monotonic()) > 0:
        try:
            data = json.loads(http(RUNTIME_HEALTH, timeout=min(3, remaining)))
            if isinstance(data, dict) and data.get("service") == "arena-runtime" and data.get("status") == "ok":
                print(f"Runtime API ready {time.monotonic() - started:.1f}s after Compose", flush=True)
                return
            reason = "unexpected health response"
        except HTTPError as exc:
            reason = f"HTTP {exc.code}"
        except (OSError, HTTPException, ValueError) as exc:
            reason = type(exc).__name__
        time.sleep(max(0, min(1, deadline - time.monotonic())))
    print(f"Runtime API unavailable after {timeout}s ({reason})", flush=True)
    raise TimeoutError("Runtime did not start")


def http(url, status=200, *, headers=None, timeout=5):
    try:
        with urlopen(Request(url, headers=headers or {}), timeout=timeout) as resp:
            require(resp.status == status, "Unexpected response status")
            return resp.read(128 * 1024)
    except HTTPError as err:
        if err.code != status:
            raise
        return b""


def ready(sha=None, *, public=False):
    url = ORIGIN if public else "http://127.0.0.1:17981"
    headers = {"User-Agent": f"Arena-site-delivery/1.0 (+https://github.com/{REPO})"}
    if not public:
        headers.update({"Host": ORIGIN.split("//")[1], "X-Forwarded-Proto": "https"})
    if not public:
        http(RUNTIME_HEALTH)
        http("http://127.0.0.1:17983/api/account/session")
        http("http://127.0.0.1:17982/ready")
    page = http(url + "/?revision=" + (sha or "check"), headers=headers, timeout=15)
    require(b"arena-session" in page, "Missing Arena login page")
    if sha:
        require(f'name="arena-revision" content="{sha}"'.encode() in page, "Entry revision not active")
        entry = re.search(rb'src="(/site-ui/[a-zA-Z0-9_-]+\.js)"', page)
        require(entry, "Login bundle not referenced")
        http(url + entry[1].decode(), headers=headers, timeout=15)
    http(url + "/api/v1/health", 401, headers=headers, timeout=12)


def health(sha=None, *, public=False):
    for attempt in range(5):
        try:
            ready(sha, public=public)
            return
        except (OSError, ValueError):
            if attempt == 4:
                raise
            time.sleep(2)


def check_inputs(stage):
    require(digest(ROOT / "app/deploy/resources/catalog.json") == (stage / "catalog.sha256").read_text(),
            "Resource catalog differs from the installed version")
    for name, checksum in worker_files(json.loads((stage / "simulation.json").read_text())):
        worker = ROOT / "site/web/engines" / name
        require(worker.is_file() and not worker.is_symlink() and digest(worker) == checksum,
                "Stage the matching private browser workers before releasing")
    health()


def installed():
    return {name: digest(ROOT / path) for name, path in PROGRAMS.items()}


def activate(stage, paths, sha):
    check_inputs(stage)
    current = installed()
    if (stage / "programs.json").exists():
        require(json.loads((stage / "programs.json").read_text()) == current,
                "Installed programs changed, retry the latest release")
        targets = []
        print("Reusing both verified programs", flush=True)
    else:
        targets = [(key, ROOT / filename) for key, filename in PROGRAMS.items()
                   if current[key] != digest(stage / key)]
    if any(name == "arena-runtime" for name, _ in targets):
        scene = json.loads(http("http://127.0.0.1:17980/api/v1/status"))["scene"]
        require(scene["physics_running"] is False and scene["phase"] in ("stopped", "configured"),
                "Stop the active native simulation before upgrading")
    backup = ROOT / "backup/delivery"
    backup.mkdir(exist_ok=True, parents=True)
    backup = Path(tempfile.mkdtemp(prefix=time.strftime("%Y%m%d-%H%M%S-") + sha[:10] + "-", dir=backup))
    shutil.copy2(ROOT / INDEX, backup / "index.html")
    for name, path in targets:
        shutil.copy2(path, backup / name)

    # Fingerprinted assets are additive. Older tabs and the backup HTML keep
    # working, including if any later health check triggers a rollback.
    for name in paths:
        target = ROOT / "site/web" / name
        source = stage / "web" / name
        if target.exists():
            require(not target.is_symlink() and digest(target) == digest(source), "Asset name collision")
        else:
            replace(source, target)
    changed = []
    step = "install"
    try:
        for name, path in targets:
            step = name
            replace(stage / name, path)
            changed.append((name, path))
            restart(name)
        step = "local services"
        health()
        step = "origin"
        replace(stage / "web/index.html", ROOT / INDEX)
        health(sha)
        step = "public HTTPS"
        health(sha, public=True)
    except BaseException as exc:
        # Show the failed step without logging URLs, responses or credentials.
        reason = f"HTTP {exc.code}" if isinstance(exc, HTTPError) else type(exc).__name__
        print(f"Activation failed at {step} ({reason}), restoring previous release", flush=True)
        replace(backup / "index.html", ROOT / INDEX)
        for name, path in reversed(changed):
            replace(backup / name, path)
        for name, _ in changed:
            restart(name)
        health()
        raise RuntimeError("Activation failed. Previous application restored.")
    print(f"Verified {sha} on the origin and its HTTPS endpoint", flush=True)


@contextmanager
def locked():
    with (ROOT / "delivery/publish.lock").open("a") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def receive(stream, archive):
    # A busy international link can take several minutes per release. Allow
    # forward progress, and always unwind TemporaryDirectory on timeout.
    limit = time.monotonic() + 690
    progress = 0
    with archive.open("xb") as out:
        while True:
            timeout = min(100, limit - time.monotonic())
            if timeout <= 0 or not select.select([stream], [], [], timeout)[0]:
                raise RuntimeError("Upload stalled or exceeded its time budget")
            chunk = os.read(stream.fileno(), 256 * 1024)
            if not chunk:
                break
            require(out.tell() + len(chunk) <= LIMIT, "Upload too large")
            out.write(chunk)
            if out.tell() >= progress + 1024 * 1024:
                progress = out.tell()
                print(f"Received {progress // (1024 * 1024)} MiB", flush=True)


class TransferUnavailable(Exception):
    """Only connectivity errors before verification permit the SSH fallback."""


def artifact_url(raw):
    # Accept only the GitHub Actions artifact service. No userinfo, alternate
    # ports, redirects or caller-chosen HTTP headers. Never log the URL.
    require(0 < len(raw) <= 8192 and all(33 <= b <= 126 for b in raw), "Invalid artifact address")
    url = urlsplit(raw.decode("ascii"))
    require(url.scheme == "https" and url.query and not url.fragment and url.path.startswith("/")
            and not url.path.startswith("//") and "\\" not in url.path
            and re.fullmatch(r"productionresultssa[a-z0-9]{1,16}\.blob\.core\.windows\.net", url.netloc),
            "Unexpected artifact address")
    return url


def fetch(stream, archive, size):
    # Multiple bounded byte ranges avoid serializing a large download on
    # a single cross-region connection. Small deltas require only one GET.
    require(0 < size <= LIMIT, "Invalid artifact size")
    raw = stream.readline(8194)
    if not raw:
        raise TransferUnavailable()
    require(raw.endswith(b"\n"), "Invalid artifact address")
    url = artifact_url(raw[:-1])
    parts = min(6, (size + 262143) // 262144)
    deadline = time.monotonic() + max(38, min(420, size / 75000))

    def copy_range(part):
        start, stop = size * part // parts, size * (part + 1) // parts
        headers = {"Accept-Encoding": "identity"}
        if parts > 1:
            headers["Range"] = f"bytes={start}-{stop - 1}"
        connection = HTTPSConnection(url.netloc, timeout=12)
        try:
            connection.request("GET", url.path + "?" + url.query, headers=headers)
            with connection.getresponse() as response:
                if response.status != (206 if parts > 1 else 200):
                    raise TransferUnavailable()
                if parts > 1:
                    require(response.getheader("Content-Range") == f"bytes {start}-{stop - 1}/{size}",
                            "Wrong artifact range")
                require(response.length == stop - start, "Invalid artifact size")
                pos = start
                while pos < stop:
                    if time.monotonic() >= deadline:
                        raise TransferUnavailable()
                    chunk = response.read(min(65536, stop - pos))
                    if not chunk:
                        raise TransferUnavailable()
                    require(pos + len(chunk) <= stop and os.pwrite(out.fileno(), chunk, pos) == len(chunk),
                            "Cannot store artifact range")
                    pos += len(chunk)
                if response.read(1):
                    raise ValueError("Artifact exceeds its size")
        except (OSError, HTTPException):
            raise TransferUnavailable() from None
        finally:
            connection.close()

    with archive.open("xb") as out:
        if parts == 1:
            copy_range(0)
        else:
            with ThreadPoolExecutor(max_workers=parts) as pool:
                list(pool.map(copy_range, range(parts)))
    require(archive.stat().st_size == size, "Incomplete download")


def main():
    os.umask(0o077)
    os.environ["XDG_RUNTIME_DIR"] = f"/run/user/{os.getuid()}"
    command = os.environ.get("SSH_ORIGINAL_COMMAND", "")
    if command == "check":
        health()
        print("Arena delivery ready")
        return
    compare = re.fullmatch(r"matches ([0-9a-f]{64}) ([0-9a-f]{64})(?: ([0-9a-f]{64}|none))?", command)
    if compare:
        if compare[3] not in (None, "none") and shutil.which("zstd") and base_id() == compare[3]:
            print("delta")
            return
        expected = dict(zip(sorted(PROGRAMS), compare.groups()[:2]))
        print("web" if installed() == expected else "site")
        return
    match = re.fullmatch(r"(publish|fetch) ([1-9][0-9]{0,18}) ([1-9][0-9]{0,18}) ([0-9a-f]{40}) (site|web|delta) ([1-9][0-9]{0,7})", command)
    require(match, "Only a verified Arena release is accepted")
    method, run, artifact, sha, kind, length = match.groups()
    size = int(length)
    require(size <= LIMIT, "Invalid transfer length")
    require(method == "fetch" or kind != "site", "A full site cannot be streamed over SSH")
    with locked(), tempfile.TemporaryDirectory(dir=ROOT / "delivery") as temp:
        # Disconnects during upload cannot affect the live site. Once
        # authenticated and verified, finish the transaction even on SSH EOF.
        archive = Path(temp) / "site.tar.gz"
        start = time.monotonic()
        if method == "fetch":
            if not select.select([sys.stdin.buffer], [], [], 20)[0]:
                raise TransferUnavailable()
            fetch(sys.stdin.buffer, archive, size)
        else:
            receive(sys.stdin.buffer, archive)
        require(archive.stat().st_size == size, "Transferred size mismatch")
        elapsed = time.monotonic() - start
        print(f"{method} {kind}: {archive.stat().st_size} bytes in {elapsed:.2f}s", flush=True)
        verify(int(run), int(artifact), sha, digest(archive), kind=kind)
        print("Verified artifact digest and main CI checks", flush=True)
        stage = Path(temp) / "stage"
        if kind == "delta":
            archive = restore_delta(archive, Path(temp))
        paths = unpack(archive, stage, sha, web_only=kind == "web", raw=kind == "delta")
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
        activate(stage, paths, sha)


if __name__ == "__main__":
    try:
        main()
    except TransferUnavailable:
        print("Direct transfer unavailable", file=sys.stderr)
        sys.exit(75)
    except (ValueError, RuntimeError) as exc:
        print(f"Delivery refused: {exc}", file=sys.stderr)
        sys.exit(1)
    except Exception as exc:
        print("Delivery failed:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)
