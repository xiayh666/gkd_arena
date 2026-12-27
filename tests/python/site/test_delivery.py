import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import tarfile
import tempfile
import unittest
from unittest.mock import patch, call

import delta
import publish
from publish import PROGRAMS, INDEX, REPO_ID, WORKFLOW, activate, unpack, verify

SHA = "e" * 40
DIGEST = "d" * 64
LOGIN = "site-ui/index-ABCD1234.js"
WORKSPACE = "site-app/Workspace-ABCD1234.js"
ENTRY = (f'<meta name="arena-revision" content="{SHA}">'
         f'<script src="/{LOGIN}"></script><link href="/{WORKSPACE}">').encode()


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.stage = self.root / "stage"
        self.files = {
            "arena-accounts": b"\x7fELF\x02\x01accounts",
            "arena-runtime": b"\x7fELF\x02\x01runtime",
            "catalog.sha256": DIGEST.encode(),
            "simulation.json": b"{}",
            "web/index.html": ENTRY,
            "web/" + LOGIN: b"login",
            "web/" + WORKSPACE: b"workspace",
            "REVISION": SHA.encode(),
        }
        for name in [INDEX, *PROGRAMS.values(), "site/web/" + WORKSPACE]:
            path = self.root / name
            path.parent.mkdir(exist_ok=True, parents=True)
            if not name.endswith(".js"):
                path.write_bytes(b"previous")
        (self.root / "site/web/site-ui").mkdir()
        patcher = patch.object(publish, "ROOT", self.root)
        patcher.start()
        self.addCleanup(patcher.stop)

    def bundle(self, extra=None):
        archive = self.root / "app.tar.gz"
        with tarfile.open(archive, "w:gz") as f:
            for name, value in self.files.items():
                member = tarfile.TarInfo(name)
                member.size = len(value)
                f.addfile(member, io.BytesIO(value))
            if extra:
                f.addfile(extra)
        return archive

    def test_direct_url_must_use_the_github_artifact_origin(self):
        origin = b"productionresultssa12.blob.core.windows.net"
        self.assertEqual(publish.artifact_url(b"https://"+origin+b"/result?part=1").netloc, origin.decode())
        for url in [b"http://"+origin+b"/result?id=x", b"https://"+origin+b"/result",
                    b"https://"+origin+b".example.org/result?x", b"https://other.example.org/a?x",
                    b"https://"+origin+b":8000/a?x", b"https://user@"+origin+b"/a?x",
                    b"https://"+origin+b"/result?value=x\r\n", b"\n", b"a"*8200]:
            with self.subTest(length=len(url)), self.assertRaises(ValueError):
                publish.artifact_url(url)

    def test_direct_transfer_is_exact_bounded_and_does_not_follow_redirects(self):
        address = b"https://productionresultssa5.blob.core.windows.net/release?part=1\n"

        def receive(status, length, file):
            data = io.BytesIO(b"content")
            data.status, data.length = status, length
            with patch.object(publish, "HTTPSConnection") as con:
                con.return_value.getresponse.return_value = data
                publish.fetch(io.BytesIO(address), self.root / file, length)
                con.return_value.request.assert_called_once_with(
                    "GET", "/release?part=1", headers={"Accept-Encoding": "identity"})

        receive(200, 7, "ok")
        self.assertEqual((self.root / "ok").read_bytes(), b"content")
        with self.assertRaises(publish.TransferUnavailable):
            receive(302, 7, "redirect")
        with self.assertRaises(publish.TransferUnavailable):
            receive(200, 10, "truncated")
        with self.assertRaises(ValueError):
            receive(200, publish.LIMIT+1, "large")
        with self.assertRaises(ValueError):
            receive(200, 4, "extra")
        with self.assertRaises(publish.TransferUnavailable):
            publish.fetch(io.BytesIO(), self.root / "empty", 100)

    def test_artifact_ranges_are_exact_and_ordered(self):
        address = b"https://productionresultssa5.blob.core.windows.net/release?part=1\n"
        content = bytes(range(255)) * 8000

        class Connection:
            wrong = False

            def __init__(self, *args, **kwargs):
                pass

            def request(self, method, endpoint, headers):
                self.start, self.end = map(int, headers["Range"].removeprefix("bytes=").split("-"))

            def getresponse(self):
                result = io.BytesIO(content[self.start:self.end+1])
                result.length = self.end + 1 - self.start
                result.status = 206
                value = f"bytes {self.start}-{self.end}/{len(content)}"
                result.getheader = lambda _: "bytes 0-0/1" if self.wrong else value
                return result

            def close(self):
                pass

        with patch.object(publish, "HTTPSConnection", Connection):
            target = self.root / "parallel"
            publish.fetch(io.BytesIO(address), target, len(content))
            self.assertEqual(target.read_bytes(), content)
            Connection.wrong = True
            with self.assertRaisesRegex(ValueError, "Wrong artifact range"):
                publish.fetch(io.BytesIO(address), self.root / "wrong", len(content))

    def test_delta_round_trip_reuses_only_verified_application_files(self):
        prior = self.bundle().rename(self.root / "old.tar.gz")
        for name, path in PROGRAMS.items():
            (self.root / path).write_bytes(self.files[name])
        for name, data in self.files.items():
            if name.startswith("web/"):
                (self.root / "site" / name).write_bytes(data)
        self.files["arena-accounts"] += b"version 2"
        self.files["web/" + WORKSPACE] += b" updated"
        current, changes = self.bundle(), self.root / "changes"
        base = delta.build(prior, SHA, current, changes, self.root)
        self.assertEqual(base, publish.base_id())
        self.stage.mkdir()
        restored = publish.restore_delta(changes, self.stage)
        self.assertEqual(restored.read_bytes(), gzip.decompress(current.read_bytes()))
        unpack(restored, self.root / "expanded", SHA, raw=True)
        self.assertEqual((self.root / "expanded/arena-accounts").read_bytes(), self.files["arena-accounts"])
        (self.root / INDEX).write_bytes(b"other revision")
        self.assertNotEqual(base, publish.base_id())
        shutil.rmtree(self.stage)
        self.stage.mkdir()
        with self.assertRaisesRegex(ValueError, "Installed files changed"):
            publish.restore_delta(changes, self.stage)

    def test_delta_cannot_reference_private_or_arbitrary_files(self):
        for i, name in enumerate(["web/../accounts", "../service", "/etc/hosts", "web/engines/program.js",
                                  "web/site-app/arena-init-ABCD1234.js", "web/agents/program.bin"]):
            with self.subTest(name=name), self.assertRaises(ValueError):
                publish.reference(sorted([*PROGRAMS, "web/index.html", name]), self.root / f"invalid{i}")

    def test_server_refuses_full_ssh_stream(self):
        with patch.dict(os.environ, {"SSH_ORIGINAL_COMMAND": f"publish 123 456 {SHA} site 4096"}):
            with self.assertRaisesRegex(ValueError, "full site cannot be streamed"):
                publish.main()

    @patch.object(publish, "check_inputs")
    @patch.object(publish, "health")
    @patch.object(publish, "restart")
    def test_verified_web_package_is_bound_to_installed_binaries(self, restart, health, *_):
        wanted = {}
        for name, path in PROGRAMS.items():
            data = self.files.pop(name)
            wanted[name] = hashlib.sha256(data).hexdigest()
            (self.root / path).write_bytes(data)
        self.files["programs.json"] = json.dumps(wanted).encode()
        paths = unpack(self.bundle(), self.stage, SHA, web_only=True)
        with self.assertRaises(ValueError):
            unpack(self.bundle(), self.root / "not-full", SHA)
        exe = self.root / PROGRAMS["arena-runtime"]
        old = exe.read_bytes()
        exe.write_bytes(b"different")
        with self.assertRaisesRegex(ValueError, "Installed programs changed"):
            activate(self.stage, paths, SHA)
        self.assertEqual((self.root / INDEX).read_bytes(), b"previous")
        exe.write_bytes(old)
        activate(self.stage, paths, SHA)
        restart.assert_not_called()
        health.assert_called_with(SHA, public=True)
        self.assertEqual((self.root / INDEX).read_bytes(), ENTRY)
        self.files["arena-runtime"] = old
        with self.assertRaises(ValueError):
            unpack(self.bundle(), self.root / "mixed", SHA, web_only=True)

    def test_archive_rules(self):
        for i, name in enumerate(["../outside", "/absolute", "web/site-app/arena-mujoco-ABCD1234.js",
                                  "web/engines/evil.js", "data.sql", "REVISION"]):
            with self.subTest(name=name), self.assertRaises(ValueError):
                extra = tarfile.TarInfo(name)
                extra.type = tarfile.SYMTYPE
                extra.linkname = "/etc/hosts"
                unpack(self.bundle(extra), self.root / f"extra{i}", SHA)
        self.files["web/site-app/arena-mujoco-ABCD1234.js"] = b"forbidden"
        with self.assertRaises(ValueError):
            unpack(self.bundle(), self.stage, SHA)

    def test_reject_other_revision_or_missing_assets(self):
        with self.assertRaises(ValueError):
            unpack(self.bundle(), self.stage, "b" * 40)
        del self.files["web/" + WORKSPACE]
        with self.assertRaises(ValueError):
            unpack(self.bundle(), self.root / "incomplete", SHA)

    def test_streaming_upload_is_bounded_and_exact(self):
        p = self.bundle()
        dest = self.root / "received"
        with p.open("rb") as stream:
            publish.receive(stream, dest)
        self.assertEqual(dest.read_bytes(), p.read_bytes())
        with p.open("rb") as stream, patch.object(publish, "LIMIT", 10), self.assertRaises(ValueError):
            publish.receive(stream, self.root / "oversized")
        with p.open("rb") as stream, patch.object(publish.select, "select", return_value=([], [], [])):
            with self.assertRaisesRegex(RuntimeError, "stalled"):
                publish.receive(stream, self.root / "timeout")

    def test_github_gates(self):
        meta = dict(id=27, repository_id=REPO_ID, head_repository_id=REPO_ID, head_sha=SHA, head_branch="main")
        artifact = dict(id=12, name=f"arena-site-{SHA}.tar.gz", expired=False,
                        digest="sha256:" + DIGEST, workflow_run=meta)
        workflow = dict(workflow_id=WORKFLOW, path=".github/workflows/arena.yml", head_sha=SHA,
                        head_branch="main", event="push", status="in_progress")
        jobs = [dict(name=n, conclusion="success", head_sha=SHA)
                for n in ("frontend", "services", "backend", "resources", "deliver")]

        def check(kind="site"):
            with patch.object(publish, "github", side_effect=[artifact, workflow, {"jobs": jobs}, {"object": head}]):
                verify(27, 12, SHA, DIGEST, kind=kind)

        head = {"sha": SHA}
        check()
        with patch.dict(artifact, {"name": f"arena-web-{SHA}.tar.gz"}):
            check("web")
            with self.assertRaises(ValueError):
                check()
        with patch.dict(artifact, {"name": f"arena-delta-{SHA}.patch"}):
            check("delta")
            with self.assertRaises(ValueError):
                check("web")
        for d, k, bad in [(head, "sha", "c" * 40), (artifact, "digest", "sha256:" + "a" * 64),
                          (meta, "head_repository_id", 0), (workflow, "event", "pull_request"),
                          (workflow, "workflow_id", 0), (meta, "head_branch", "branch"),
                          (jobs[2], "conclusion", "failure")]:
            with self.subTest(key=k), patch.dict(d, {k: bad}), self.assertRaises(ValueError):
                check()

    def test_runtime_waits_for_its_api_after_static_web_is_healthy(self):
        now = 0

        def advance(seconds):
            nonlocal now
            now += seconds

        slow_start = [ConnectionRefusedError(), publish.HTTPError("localhost", 502, "", {}, None),
                      b"<html>installer</html>", b'{"status":"ok","service":"other"}',
                      b'{"service":"arena-runtime","status":"starting"}'] * 3
        with patch.object(publish.subprocess, "run"), \
                patch.object(publish.time, "monotonic", side_effect=lambda: now), \
                patch.object(publish.time, "sleep", side_effect=advance), \
                patch.object(publish, "http", side_effect=slow_start + [
                    b'{"service":"arena-runtime","status":"ok","api_version":1}']) as http:
            publish.restart("arena-runtime")
            self.assertEqual(now, 15)
            self.assertEqual(http.call_args_list, [call(publish.RUNTIME_HEALTH, timeout=3)] * 16)
            publish.restart("arena-accounts")
            self.assertEqual(http.call_count, 16)

    def test_runtime_wait_uses_a_deadline_and_limits_the_last_request(self):
        now = 0

        def advance(seconds):
            nonlocal now
            now += seconds

        with patch.object(publish.time, "monotonic", side_effect=lambda: now), \
                patch.object(publish.time, "sleep", side_effect=advance), \
                patch.object(publish, "http", side_effect=ConnectionResetError()) as http:
            with self.assertRaises(TimeoutError):
                publish.wait_for_runtime(timeout=2.5)
            self.assertEqual(now, 2.5)
            self.assertEqual(http.call_args_list,
                             [call(publish.RUNTIME_HEALTH, timeout=t) for t in (2.5, 1.5, .5)])

    @patch.object(publish, "check_inputs")
    @patch.object(publish, "http", return_value=b'{"scene":{"phase":"configured","physics_running":false}}')
    @patch.object(publish, "health")
    @patch.object(publish.subprocess, "run")
    @patch.object(publish, "wait_for_runtime", side_effect=[TimeoutError(), None])
    def test_cold_start_timeout_waits_for_restored_runtime_before_returning(self, wait, restart, health, *_):
        with self.assertRaisesRegex(RuntimeError, "restored"):
            activate(self.stage, unpack(self.bundle(), self.stage, SHA), SHA)
        self.assertEqual(wait.call_count, 2)
        self.assertEqual(restart.call_count, 2)
        health.assert_called_once_with()
        for path in [INDEX, *PROGRAMS.values()]:
            self.assertEqual((self.root / path).read_bytes(), b"previous")

    def test_requires_matching_private_workers(self):
        paths = unpack(self.bundle(), self.stage, SHA)
        catalog = self.root / "app/deploy/resources/catalog.json"
        catalog.parent.mkdir()
        catalog.write_bytes(b"catalog")
        (self.stage / "catalog.sha256").write_text(publish.digest(catalog))
        (self.stage / "simulation.json").write_text(json.dumps({
            "workers": dict.fromkeys(["mujoco", "navigation", "planner"], DIGEST)}))
        with self.assertRaisesRegex(ValueError, "private browser workers"):
            activate(self.stage, paths, SHA)
        self.assertEqual((self.root / INDEX).read_bytes(), b"previous")

    @patch.object(publish, "check_inputs")
    @patch.object(publish, "http", return_value=b'{"scene":{"phase":"running","physics_running":true}}')
    def test_busy_does_not_touch_running_simulation(self, *_):
        with self.assertRaisesRegex(ValueError, "active native simulation"):
            activate(self.stage, unpack(self.bundle(), self.stage, SHA), SHA)
        for path in [INDEX, *PROGRAMS.values()]:
            self.assertEqual((self.root / path).read_bytes(), b"previous")

    @patch.object(publish, "check_inputs")
    @patch.object(publish, "health")
    @patch.object(publish, "restart")
    def test_web_only_never_restarts_services(self, restart, health, *_):
        paths = unpack(self.bundle(), self.stage, SHA)
        for name, dest in PROGRAMS.items():
            (self.root / dest).write_bytes(self.files[name])
        activate(self.stage, paths, SHA)
        restart.assert_not_called()
        self.assertEqual((self.root / INDEX).read_bytes(), ENTRY)
        health.assert_called_with(SHA, public=True)

    @patch.object(publish, "check_inputs")
    @patch.object(publish, "http", return_value=b'{"scene":{"phase":"configured","physics_running":false}}')
    @patch.object(publish, "health", side_effect=[None, None, OSError("public check failed"), None])
    @patch.object(publish, "restart")
    def test_health_failure_restores_html_and_binaries(self, restart, *_):
        with self.assertRaisesRegex(RuntimeError, "restored"):
            activate(self.stage, unpack(self.bundle(), self.stage, SHA), SHA)
        self.assertEqual(restart.call_args_list, [call(k) for k in PROGRAMS] * 2)
        for path in [INDEX, *PROGRAMS.values()]:
            self.assertEqual((self.root / path).read_bytes(), b"previous")
