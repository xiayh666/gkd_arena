"""Run each unittest suite with only its own script directory on the import path."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import unittest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SOURCES = {
    "ci": ("tests/python",),
    "agent": ("services/arena-agent",),
    "site": ("deploy/site",),
    "resources": ("deploy/resources", "tools"),
}
TOOLS = sorted(p.name for p in HERE.iterdir()
               if p.is_dir() and p.name not in SOURCES and not p.name.startswith((".", "_")))


class SuiteResult(unittest.TextTestResult):
    """Count successes directly. One method can produce several subtest failures."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.passed = 0

    def addSuccess(self, test):
        self.passed += 1
        super().addSuccess(test)


def run(name):
    sources = SOURCES.get(name, (f"tools/{name}",))
    for directory in sources:
        if not (ROOT / directory).is_dir():
            raise SystemExit(f"No source directory for {name}: {directory}")
    sys.path[:0] = [str(ROOT / folder) for folder in sources]
    suite = unittest.TestLoader().discover(str(HERE / name), pattern="test_*.py")
    if not suite.countTestCases():
        raise SystemExit(f"No tests discovered in {name}")
    result = unittest.TextTestRunner(verbosity=2, resultclass=SuiteResult).run(suite)
    if summary := os.getenv("GITHUB_STEP_SUMMARY"):
        failed = len(result.failures) + len(result.errors) + len(result.unexpectedSuccesses)
        skipped = len(result.skipped)
        expected = len(result.expectedFailures)
        with open(summary, "a", encoding="utf-8") as page:
            page.write(f"- Python · {name}　{result.passed} 通过，{failed} 条失败记录，{skipped} 跳过")
            page.write(f"，{expected} 预期失败\n" if expected else "\n")
    if result.skipped and os.environ.get("GITHUB_ACTIONS") == "true":
        raise SystemExit(f"Missing CI prerequisites in {name}: {result.skipped}")
    return result.wasSuccessful()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("suite", choices=["tools", *SOURCES, *TOOLS])
    selected = parser.parse_args().suite
    if selected == "tools":
        # Sibling imports such as "local" and "start" must not leak across tools.
        failed = []
        if not TOOLS:
            raise SystemExit("No tool suites found")
        for name in TOOLS:
            print(f"::group::{name}" if os.getenv("GITHUB_ACTIONS") else name, flush=True)
            if subprocess.call([sys.executable, __file__, name]):
                failed.append(name)
            if os.getenv("GITHUB_ACTIONS"):
                print("::endgroup::", flush=True)
        if failed:
            raise SystemExit(f"Failed suites: {', '.join(failed)}")
    else:
        sys.exit(0 if run(selected) else 1)
