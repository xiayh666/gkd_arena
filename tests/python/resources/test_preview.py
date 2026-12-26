"""Exercise the browser-only object route independently from host installation."""
import hashlib
import http.client
import io
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer

from client import Handler, Installer


class PreviewTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.data = b"local model"
        self.preview = dict(path="frontend/dist/assets/robots/model.glb", size=len(self.data),
                            sha256=hashlib.sha256(self.data).hexdigest())
        self.mesh = dict(path="assets/simulation/mesh.obj", size=4, sha256=hashlib.sha256(b"mesh").hexdigest())
        self.installer = Installer(Path(root.name), "http://store", {
            "schema": 1, "packages": [dict(id="robot", requires=[], files=[self.preview, self.mesh])],
        })
        target = patch("client.installer", self.installer, create=True)
        target.start()
        self.addCleanup(target.stop)
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.client = http.client.HTTPConnection(*server.server_address, timeout=3)
        self.addCleanup(self.client.close)
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()

    def request(self, item):
        self.client.request("GET", "/api/v1/resources/objects/" + item["sha256"])
        response = self.client.getresponse()
        return response.status, response.read()

    def test_only_browser_assets(self):
        with patch("client.urlopen") as source:
            self.assertEqual(self.request(self.mesh)[0], 404)
            self.assertEqual(self.request({"sha256": "0"*64})[0], 404)
            source.assert_not_called()

    def test_installed_file_is_reused_without_contacting_store(self):
        path = self.installer.path(self.preview)
        path.parent.mkdir(parents=True)
        path.write_bytes(self.data)
        with patch("client.urlopen") as source:
            self.assertEqual(self.request(self.preview), (200, self.data))
            source.assert_not_called()

    def test_read_does_not_start_host_install(self):
        stream = io.BytesIO(self.data)
        stream.status = 200
        stream.headers = {"Content-Length": str(len(self.data))}
        with patch("client.urlopen", return_value=stream) as source:
            self.assertEqual(self.request(self.preview), (200, self.data))
            source.assert_called_once_with("http://store/objects/" + self.preview["sha256"], timeout=25)
        self.assertFalse(self.installer.path(self.preview).exists())
        self.assertFalse(self.installer.queue)

    def test_mismatched_size_fails(self):
        stream = io.BytesIO(self.data)
        stream.status = 200
        stream.headers = {"Content-Length": "2"}
        with patch("client.urlopen", return_value=stream):
            self.assertEqual(self.request(self.preview)[0], 502)
        self.assertTrue(stream.closed)
