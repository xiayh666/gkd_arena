"""Exercise the production installer against the independently packaged HTTP server."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import urlopen

from client import CATALOG, Installer


@unittest.skipUnless(os.getenv("RESOURCE_STORE_BIN"), "set RESOURCE_STORE_BIN to the Linux executable")
class StoreIntegrationTest(unittest.TestCase):
    def test_catalog_and_partial_download(self):
        binary = Path(os.environ["RESOURCE_STORE_BIN"]).resolve(strict=True)
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            store = base / "store"
            source = base / "source"
            (source / "objects").mkdir(parents=True)
            payload = b"example asset" * 1024
            digest = hashlib.sha256(payload).hexdigest()
            (source / "objects" / digest).write_bytes(payload)
            item = {"path": "assets/demo.glb", "size": len(payload), "sha256": digest}
            manifest = {"schema": 1, "packages": [{
                "id": "demo", "name": "Demo", "version": "1", "category": "test",
                "files": [item], "requires": [],
            }]}
            (source / "catalog.json").write_text(json.dumps(manifest))
            subprocess.run([binary, "publish", "-data", store, "-from", source,
                            "-reserve-mib", "0"], check=True)
            with patch.dict(os.environ, {"no_proxy": "127.0.0.1", "NO_PROXY": "127.0.0.1"}), \
                    subprocess.Popen([binary, "serve", "-data", store, "-listen", "127.0.0.1:0"],
                                     stderr=subprocess.PIPE, text=True) as server:
                try:
                    address = server.stderr.readline().strip().split()[-1]
                    self.assertRegex(address, r"^127\.0\.0\.1:\d+$")
                    url = "http://" + address
                    deadline = time.monotonic() + 8
                    while True:
                        try:
                            with urlopen(url + "/readyz", timeout=3) as response:
                                self.assertEqual(json.load(response)["state"], "ready")
                            break
                        except HTTPError as exc:
                            if exc.code != 503 or time.monotonic() > deadline:
                                raise
                            time.sleep(0.05)
                    installer = Installer(base / "install", url, manifest)
                    path = installer.path(item)
                    path.parent.mkdir(parents=True)
                    installer.partial(path).write_bytes(payload[:17])
                    installer.fetch(item)
                    self.assertEqual(path.read_bytes(), payload)
                    self.assertEqual(installer.status()["packages"][0]["state"], "installed")
                    with urlopen(url + "/api/v1/status", timeout=3) as response:
                        self.assertEqual(json.load(response)["sent"], len(payload) - 17)
                finally:
                    server.terminate()
                    server.wait(timeout=25)

    def test_bundled_manifest(self):
        # The real pinned catalog must still parse without checking in large model files.
        binary = Path(os.environ["RESOURCE_STORE_BIN"]).resolve(strict=True)
        with tempfile.TemporaryDirectory() as td:
            raw = CATALOG.read_bytes()
            (Path(td) / "catalog.json").write_bytes(raw)
            rows = subprocess.check_output([binary, "list", "-data", td], text=True)
            self.assertIn(hashlib.sha256(raw).hexdigest(), rows)
