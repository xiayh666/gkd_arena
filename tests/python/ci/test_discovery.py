"""Every committed automated test needs a matching discovery rule."""
from pathlib import PurePosixPath
import re
import subprocess
import unittest

from run import ROOT, SOURCES, TOOLS


class DiscoveryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        paths = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT)
        cls.files = [PurePosixPath(name) for name in paths.decode().split("\0") if name]

    def test_frontend_suites_match_vitest_projects(self):
        for path in self.files:
            if path.parts[0] == "frontend" and re.search(r"\.(test|spec)\.[cm]?[jt]sx?$", path.name):
                with self.subTest(file=str(path)):
                    self.assertRegex(str(path), r"^frontend/tests/(unit|components|integration)/.+\.test\.tsx?$")

    def test_browser_checks_stay_outside_vitest(self):
        for path in self.files:
            if path.parts[0] == "frontend" and path.name.endswith("-check.mjs"):
                with self.subTest(file=str(path)):
                    self.assertRegex(str(path), r"^frontend/tests/browser/[^/]+/[^/]+-check\.mjs$")

    def test_python_suites_are_discoverable_or_explicitly_private(self):
        suites = {f"tests/python/{name}" for name in (*SOURCES, *TOOLS)}
        for path in self.files:
            if path.match("test_*.py") or path.match("*_test.py"):
                with self.subTest(file=str(path)):
                    self.assertIn(str(path.parent), suites | {"tests/private"})
                    self.assertRegex(path.name, r"^test_.+\.py$")
