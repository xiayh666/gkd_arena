"""The server can be rebuilt from a pinned install catalog without any model bytes."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
from resource_library import create_library, definitions, write_library
from resource_store import group, publish


def objects(data):
    return {(f["sha256"], f["size"]) for p in data["packages"] for f in p["files"]}


class LibraryTest(unittest.TestCase):
    def test_existing_catalog_has_human_names_and_no_install_paths(self):
        src = ROOT / "deploy/resources/catalog.json"
        raw = src.read_bytes()
        client = json.loads(raw)
        with tempfile.TemporaryDirectory() as td:
            path = write_library(src, Path(td))
            release = json.loads(path.read_bytes())
            self.assertEqual(src.read_bytes(), raw)
            self.assertEqual(objects(client), objects(release))
        config = definitions()
        for pack in client["packages"]:
            for f in pack["files"]:
                self.assertIn(group(Path(f["path"]), config), config)
        by_id = {p["id"]: p for p in release["packages"]}
        for pack in by_id.values():
            for f in pack["files"]:
                self.assertNotIn("path", f)
                self.assertNotIn("/", f["filename"])
                self.assertTrue(f["label"])
        self.assertEqual({item["filename"] for item in by_id["world"]["files"]},
                         {"field.stl", "field-collision.stl"})
        self.assertTrue(any(f["group"] == "外观网格" for f in by_id["infantry"]["files"]))
        self.assertEqual(by_id["heavy"]["series"], by_id["heavy-legacy"]["series"])
        self.assertTrue(any("左臂肩部" in f["label"] for f in by_id["heavy"]["files"]))
        self.assertTrue(any("DM-J4310" in f["label"] for f in by_id["devices"]["files"]))

    def test_publish_custom_definition(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            source = Path("assets/example/1/part.stl")
            (root / source).parent.mkdir(parents=True)
            (root / source).write_bytes(b"tiny example")
            config = root / "deploy/resources/library.json"
            config.parent.mkdir(parents=True)
            config.write_text(json.dumps({"fixture": {
                "name": "Fixture", "category": "Tools", "tags": ["Demo"], "version": "1",
                "requires": [], "sources": ["assets/example/{version}/*"],
            }}))
            out = root / "store"
            publish(root, out, [source])
            client = json.loads((out / "arena-install.json").read_bytes())
            server = json.loads((out / "catalog.json").read_bytes())
            self.assertEqual(client["packages"][0]["files"][0]["path"], str(source))
            pack = server["packages"][0]
            self.assertEqual(pack["tags"], ["Demo"])
            self.assertEqual(pack["files"][0]["filename"], "part.stl")
            self.assertEqual(objects(client), objects(server))
            self.assertEqual(objects(server), {(sha256(b"tiny example").hexdigest(), 12)})
            with self.assertRaises(ValueError):
                group(Path("other/file.bin"), definitions(root))
            with self.assertRaises(ValueError):
                write_library(out / "catalog.json", out, root)
            client["packages"][0]["files"] *= 2
            with self.assertRaises(ValueError):
                create_library(client, root)
