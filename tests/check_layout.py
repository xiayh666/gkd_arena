"""Fail CI when a tracked test would fall outside the configured test suites."""
from pathlib import PurePosixPath
import re
import subprocess

tracked = subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0")
errors = []
for file in tracked:
    path = PurePosixPath(file)
    if file.startswith("frontend/"):
        if re.search(r"\.(test|spec)\.[cm]?[jt]sx?$", path.name):
            if not re.fullmatch(r"frontend/tests/(unit|components|integration)/.+\.test\.tsx?", file):
                errors.append(f"{file} must be a .test.ts(x) file under frontend/tests/unit, components or integration")
        if file.endswith("-check.mjs") and not file.startswith("frontend/tests/browser/"):
            errors.append(f"{file} belongs under frontend/tests/browser/<domain>/")
    if path.match("test_*.py") or path.match("*_test.py"):
        if not re.fullmatch(r"tests/(python/[^/]+|private)/test_[^/]+\.py", file):
            errors.append(f"{file} belongs under tests/python/<suite>/ as test_<name>.py")

if errors:
    raise SystemExit("\n".join(errors))
