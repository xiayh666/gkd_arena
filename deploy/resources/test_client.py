import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from io import BytesIO
from client import Installer


class Response(BytesIO):
    status = 200
    headers = {}


class DownloadTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.file = dict(path="assets/robot.glb", size=6, sha256=hashlib.sha256(b"abcdef").hexdigest())
        self.client = Installer(root, "http://test", dict(schema=1, packages=[
            dict(id="device", requires=[], files=[self.file]),
            dict(id="robot", requires=["device"], files=[])]))
        self.path = self.client.path(self.file)
        self.path.parent.mkdir()

    def test_deps(self):
        self.assertEqual(self.client.resolve(["robot", "device"]), ["device", "robot"])
        with self.assertRaises(ValueError):
            self.client.resolve(["unknown"])

    def test_resume(self):
        self.client.partial(self.path).write_bytes(b"abc")
        data = Response(b"def")
        data.status = 206
        data.headers = {"Content-Range": "bytes 3-5/6"}
        with patch("client.urlopen", return_value=data) as request:
            self.client.fetch(self.file)
            self.assertEqual(request.call_args.args[0].get_header("Range"), "bytes=3-")
        self.assertEqual(self.path.read_bytes(), b"abcdef")
        self.client.fetch(self.file)

    def test_failed_verification_preserves_original(self):
        self.path.write_bytes(b"edited")
        with patch("client.urlopen", return_value=Response(b"abcdef" + b"!")):
            with self.assertRaises(ValueError):
                self.client.fetch(self.file)
        with patch("client.urlopen", return_value=Response(b"badbad")):
            with self.assertRaises(ValueError):
                self.client.fetch(self.file)
        self.assertEqual(self.path.read_bytes(), b"edited")
        with patch("client.urlopen", return_value=Response(b"abcdef")):
            self.client.fetch(self.file)
        self.assertEqual(next(self.path.parent.glob("*.arena-backup-*")).read_bytes(), b"edited")

    def test_invalid_path(self):
        for path in ["assets/../danger.glb", "/tmp/file.bin", "frontend/dist/index.js"]:
            with self.assertRaises(ValueError):
                self.client.path(dict(path=path))
