import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch, call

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

    def test_github_gates(self):
        meta = dict(id=27, repository_id=REPO_ID, head_repository_id=REPO_ID, head_sha=SHA, head_branch="main")
        artifact = dict(id=12, name=f"arena-site-{SHA}.tar.gz", expired=False,
                        digest="sha256:" + DIGEST, workflow_run=meta)
        workflow = dict(workflow_id=WORKFLOW, path=".github/workflows/arena.yml", head_sha=SHA,
                        head_branch="main", event="push", status="in_progress")
        jobs = [dict(name=n, conclusion="success", head_sha=SHA)
                for n in ("frontend", "services", "backend", "resources", "deliver")]

        def check():
            with patch.object(publish, "github", side_effect=[artifact, workflow, {"jobs": jobs}, {"object": head}]):
                verify(27, 12, SHA, DIGEST)

        head = {"sha": SHA}
        check()
        for d, k, bad in [(head, "sha", "c" * 40), (artifact, "digest", "sha256:" + "a" * 64),
                          (meta, "head_repository_id", 0), (workflow, "event", "pull_request"),
                          (workflow, "workflow_id", 0), (meta, "head_branch", "branch"),
                          (jobs[2], "conclusion", "failure")]:
            with self.subTest(key=k), patch.dict(d, {k: bad}), self.assertRaises(ValueError):
                check()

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
