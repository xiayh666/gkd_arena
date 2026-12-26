"""Exercise staging with synthetic files. No vehicle, actual build or production signing key."""
import hashlib
import importlib.util
import io
import json
import re
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]

spec = importlib.util.spec_from_file_location("stage_agents", ROOT / "deploy/site/stage-agents.py")
agents = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agents)


class PublishedMetadata(unittest.TestCase):
    def test_site_metadata_agrees_with_agent_source(self):
        data = json.loads(agents.MANIFEST.read_text())
        source = ROOT / "services/arena-agent/internal/release/release.go"
        version = re.search(r'var Version = "([^"]+)"', source.read_text()).group(1)
        self.assertEqual(set(data), {"amd64", "arm64"})
        for arch, item in data.items():
            self.assertEqual(set(item), {"release", "installer"})
            self.assertEqual(item["release"]["version"], version)
            self.assertEqual(item["release"]["arch"], arch)
            self.assertRegex(item["release"]["signature"], r"^[a-f0-9]{128}$")
            self.assertRegex(item["release"]["signer"], r"^[a-f0-9]{32}$")
            for asset in item.values():
                self.assertTrue(0 < asset["size"] <= agents.LIMIT)
                self.assertRegex(asset["sha256"], r"^[a-f0-9]{64}$")
        self.assertEqual(data["amd64"]["release"]["signer"], data["arm64"]["release"]["signer"])


class AgentPackages(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.dest = self.root / "staged"
        for arch in agents.ARCHES:
            data = ("test program " + arch).encode()
            name = "arena-agent-linux-" + arch
            (self.root / (name + ".bin")).write_bytes(data)
            release = dict(arch=arch, size=len(data), sha256=hashlib.sha256(data).hexdigest(),
                           signature="1" * 128, signer="2" * 32, version="1.2.0")
            (self.root / (name + ".json")).write_text(json.dumps(release))
            self.archive(name, data)
        self.manifest = self.root / "agent.json"
        self.manifest.write_text(json.dumps(agents.inspect(self.root)))
        setting = patch.object(agents, "MANIFEST", self.manifest)
        setting.start()
        self.addCleanup(setting.stop)

    def archive(self, name, data, extra=None):
        entries = ["arena-agent", "arena-agent.service", "example.json", "install.py", "install.sh", "README.md"]
        if extra:
            entries.append(extra)
        with tarfile.open(self.root / (name + ".tar.gz"), "w:gz") as bundle:
            for entry in entries:
                item = tarfile.TarInfo(name + "/" + entry)
                content = data if entry == "arena-agent" else b"test"
                item.size = len(content)
                bundle.addfile(item, io.BytesIO(content))

    def test_stages_only_hash_named_installers_and_executables(self):
        for _ in range(2):
            agents.stage(self.root, self.dest)
        self.assertEqual(len(list(self.dest.iterdir())), 4)
        for path in self.dest.iterdir():
            self.assertIn(agents.digest(path), path.name)
            self.assertTrue(path.name.endswith((".bin", ".tar.gz")))
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_rejects_mismatched_binary_and_archive(self):
        self.archive("arena-agent-linux-arm64", b"different")
        with self.assertRaisesRegex(ValueError, "different executables"):
            agents.stage(self.root, self.dest)
        self.assertFalse(self.dest.exists())

    def test_rejects_unexpected_files_and_links(self):
        self.archive("arena-agent-linux-amd64", b"test program amd64", "../unexpected")
        with self.assertRaisesRegex(ValueError, "Unexpected"):
            agents.inspect(self.root)
        path = self.root / "arena-agent-linux-amd64.bin"
        path.rename(self.root / "source")
        path.symlink_to(self.root / "source")
        with self.assertRaisesRegex(ValueError, "Invalid Agent file"):
            agents.inspect(self.root)

    def test_rejects_versions_or_signers_that_differ_between_architectures(self):
        path = self.root / "arena-agent-linux-arm64.json"
        manifest = json.loads(path.read_text())
        for key, value in (("signer", "9" * 32), ("version", "1.2.1")):
            path.write_text(json.dumps({**manifest, key: value}))
            with self.assertRaisesRegex(ValueError, "different versions or signers"):
                agents.inspect(self.root)

    def test_staging_refuses_a_stale_site_manifest(self):
        site = json.loads(self.manifest.read_text())
        site["arm64"]["installer"]["size"] += 1
        self.manifest.write_text(json.dumps(site))
        with self.assertRaisesRegex(ValueError, "reviewed site manifest"):
            agents.stage(self.root, self.dest)
        self.assertFalse(self.dest.exists())
