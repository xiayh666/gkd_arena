"""Synthetic program releases only. No actual packages or signing material."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import check_programs as programs

SITE = Path(__file__).resolve().parents[3] / "deploy/site"
spec = importlib.util.spec_from_file_location("stage_programs", SITE / "stage-programs.py")
staging = importlib.util.module_from_spec(spec)
spec.loader.exec_module(staging)


def release(data=b"example", **changes):
    return {**dict(id="control", arch="amd64", version="1.2.3", size=len(data),
                   sha256=hashlib.sha256(data).hexdigest(), signer="b" * 32, signature="c" * 128), **changes}


class ProgramManifestTests(unittest.TestCase):
    def test_repository_index_is_empty_metadata_only(self):
        self.assertEqual(programs.validate(SITE / "vehicle-programs.example.json"), {"schema": 1, "releases": []})

    def test_valid_release_metadata_does_not_read_payload(self):
        manifest = {"schema": 1, "releases": [release(), release(arch="arm64"), release(arch="any")]}
        self.assertEqual(programs.validate_index(manifest), manifest)

    def test_invalid_schema_types_fields_and_versions_are_rejected(self):
        for schema in (True, 1.0, 2, None):
            with self.subTest(schema=schema), self.assertRaises(ValueError):
                programs.validate_index({"schema": schema, "releases": []})
        for changes in ({"id": "../escape"}, {"arch": "fake-amd64"}, {"arch": []}, {"version": "01.2.3"},
                        {"size": True}, {"size": 0}, {"size": programs.MAX_ARCHIVE + 1}, {"sha256": "A" * 64},
                        {"signer": None}, {"signature": "0" * 129}, {"unexpected": "field"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                programs.validate_index({"schema": 1, "releases": [release(**changes)]})
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            programs.validate_index({"schema": 1, "releases": [release(), release(b"different")]})

    def test_rejects_duplicate_json_keys_and_oversize_files(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "index.json"
            for value in ('{"schema":1,"releases":[],"releases":[]}', '{"id":"a","id":"b"}', " " * (programs.MAX_INDEX + 1)):
                path.write_text(value)
                with self.assertRaises(ValueError):
                    programs.read_metadata(path)


class ProgramStagingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "signed"
        self.source.mkdir()
        self.dest = self.root / "programs"
        self.dest.mkdir(mode=0o755)
        self.index = self.dest / "index.json"
        self.previous = b'{"schema": 1, "releases": []}\n'
        self.index.write_bytes(self.previous)
        self.item = self.pair("example-1.2.3", b"example")
        self.target = self.dest / f"control-amd64-{self.item['sha256']}.tar.gz"

    def pair(self, name, data, **changes):
        item = release(data, **changes)
        (self.source / (name + ".json")).write_text(json.dumps(item))
        (self.source / (name + ".tar.gz")).write_bytes(data)
        return item

    def assert_unchanged(self):
        self.assertEqual(self.index.read_bytes(), self.previous)
        self.assertFalse(list(self.dest.glob(".program-*")))

    def test_pairs_publish_a_complete_private_snapshot_and_can_be_reused(self):
        second = self.pair("other", b"arm program", arch="arm64")
        for _ in range(2):
            staging.stage(self.source, self.dest)
            self.assertEqual(programs.validate(self.index), {"schema": 1, "releases": [self.item, second]})
            self.assertEqual(self.target.read_bytes(), b"example")
            self.assertEqual((self.dest / f"control-arm64-{second['sha256']}.tar.gz").read_bytes(), b"arm program")
            self.assertEqual(len(list(self.dest.iterdir())), 3)
            self.assertEqual(self.dest.stat().st_mode & 0o777, 0o700)
            for path in self.dest.iterdir():
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_indexed_snapshot_and_explicit_withdrawal(self):
        staging.stage(self.source, self.dest)
        snapshot = self.root / "snapshot"
        staging.stage(self.dest, snapshot)
        self.assertEqual((snapshot / self.target.name).read_bytes(), b"example")
        empty = self.root / "empty"
        empty.mkdir()
        with self.assertRaises(ValueError):
            staging.stage(empty, snapshot)
        self.assertEqual(programs.validate(snapshot / "index.json")["releases"], [self.item])
        (empty / "index.json").write_bytes(self.previous)
        staging.stage(empty, snapshot)
        self.assertEqual(programs.validate(snapshot / "index.json")["releases"], [])

    def test_incomplete_and_duplicate_pairs_do_not_change_index(self):
        self.pair("extra", b"duplicate")
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            staging.stage(self.source, self.dest)
        (self.source / "extra.json").unlink()
        with self.assertRaises(ValueError):
            staging.stage(self.source, self.dest)
        self.assert_unchanged()

    def test_late_size_or_digest_mismatch_keeps_previous_index(self):
        for change in ({"size": 1}, {"size": 99}, {"sha256": "0" * 64}):
            self.pair("second", b"wrong", arch="arm64", **change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                staging.stage(self.source, self.dest)
            self.assert_unchanged()

    def test_existing_digest_named_file_is_verified(self):
        self.target.write_bytes(b"altered")
        with self.assertRaises(ValueError):
            staging.stage(self.source, self.dest)
        self.assert_unchanged()

    def test_interrupted_or_corrupted_copy_cleans_private_temporary(self):
        def interrupted(src, dest, **kwargs):
            dest.write(src.read(1))
            raise OSError("out of space")

        def corrupted(src, dest, **kwargs):
            dest.write(b"changed")

        for copy, error in ((interrupted, OSError), (corrupted, ValueError)):
            with patch.object(staging.shutil, "copyfileobj", side_effect=copy), self.assertRaises(error):
                staging.stage(self.source, self.dest)
            self.assertFalse(self.target.exists())
            self.assert_unchanged()

    def test_index_replacement_is_last_and_can_fail_safely(self):
        replace = os.replace

        def fail_index(source, target):
            self.assertEqual(self.index.read_bytes(), self.previous)
            if target == self.index:
                self.assertEqual(self.target.read_bytes(), b"example")
                raise OSError("index switch interrupted")
            replace(source, target)

        with patch.object(staging.os, "replace", side_effect=fail_index), self.assertRaises(OSError):
            staging.stage(self.source, self.dest)
        self.assert_unchanged()

    def test_no_links_in_sources_or_destinations(self):
        for path in (self.source / "example-1.2.3.json", self.source / "example-1.2.3.tar.gz",
                     self.index, self.target, self.source, self.dest):
            with self.subTest(path=path.name):
                original = self.root / "original"
                if path.exists():
                    path.rename(original)
                path.symlink_to(original)
                try:
                    with self.assertRaises(ValueError):
                        staging.stage(self.source, self.dest)
                finally:
                    path.unlink()
                    if original.exists():
                        original.rename(path)
                self.assert_unchanged()
