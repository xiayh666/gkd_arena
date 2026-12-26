"""Upgrade the simulated unit tree in a temporary directory, without running systemd."""
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import call, patch

import install


class UpgradeTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.files = dict(ROOT=self.root, BIN=self.root / "previous-agent",
                          UNIT=self.root / "agent.service", CONFIG=self.root / "config.json",
                          DROP=self.root / "overrides/tls.conf", STATE=self.root / "overrides/arena-updates.conf")
        for change in (patch.multiple(install, **self.files), patch.object(install.os, "geteuid", return_value=0),
                       patch.object(install.shutil, "which", return_value="/test/systemctl"),
                       patch.object(install, "invoke"), patch.object(install.sys, "argv", ["install.py", "--upgrade"])):
            change.start()
            self.addCleanup(change.stop)
        self.source = self.root / "arena-agent"
        self.source.write_bytes(b"new")
        install.BIN.write_bytes(b"previous")
        install.UNIT.write_text("[Service]\nDynamicUser=yes\n")
        install.CONFIG.write_text('{"custom":true}')
        install.DROP.parent.mkdir()
        install.DROP.write_text("unchanged")

    def test_upgrades_early_installation_without_overwriting_configuration(self):
        install.main()
        self.assertEqual(install.BIN.read_bytes(), b"new")
        self.assertIn("StateDirectory=arena-agent", install.STATE.read_text())
        self.assertEqual(install.CONFIG.read_text(), '{"custom":true}')
        self.assertEqual(install.DROP.read_text(), "unchanged")
        self.assertEqual(install.UNIT.read_text(), "[Service]\nDynamicUser=yes\n")
        install.invoke.assert_has_calls([call("systemctl", "daemon-reload"),
                                         call("systemctl", "restart", "arena-agent.service"),
                                         call("systemctl", "is-active", "--quiet", "arena-agent.service")])

    def test_preflight_makes_no_changes(self):
        with patch.object(install.sys, "argv", ["install.py", "--upgrade", "--check"]):
            install.main()
        self.assertEqual(install.BIN.read_bytes(), b"previous")
        self.assertFalse(install.STATE.exists())
        install.invoke.assert_called_once_with(self.source, "--version")

    def test_restart_failure_restores_previous_executable_and_unit(self):
        def run(*args):
            if "is-active" in args:
                raise subprocess.CalledProcessError(1, "fixture")
        install.invoke.side_effect = run
        with self.assertRaises(subprocess.CalledProcessError):
            install.main()
        self.assertEqual(install.BIN.read_bytes(), b"previous")
        self.assertFalse(install.STATE.exists())
        self.assertEqual(install.DROP.read_text(), "unchanged")
        install.invoke.assert_called_with("systemctl", "restart", "arena-agent.service")

    def test_existing_override_is_preserved(self):
        install.STATE.write_text("operator override")
        install.main()
        self.assertEqual(install.STATE.read_text(), "operator override")
        self.assertNotIn(call("systemctl", "daemon-reload"), install.invoke.call_args_list)
