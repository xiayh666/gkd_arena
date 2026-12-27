"""Upgrade the simulated unit tree in a temporary directory, without running systemd."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import call, patch
from types import SimpleNamespace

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

    def program_options(self):
        self.public = self.root / "program.pub"
        self.public.write_text("a" * 64 + "\n")
        self.account = SimpleNamespace(pw_uid=1001)
        lookup = patch.object(install.pwd, "getpwnam", return_value=self.account)
        lookup.start()
        self.addCleanup(lookup.stop)
        return ["--user", "fixture", "--program-public-key", str(self.public)]

    def run_with(self, *args):
        with patch.object(install.sys, "argv", ["install.py", *args]):
            install.main()

    def test_first_install_requires_explicit_program_grant(self):
        options = self.program_options()
        (self.root / "example.json").write_text('{"users":[],"shortcuts":[]}')
        host = self.root / "host.pub"
        host.write_text("fixture")
        args = ["--tailscale", "--host-public-key", str(host)]
        with patch.object(install.sys, "argv", ["install.py", *args, "--user", "fixture"]):
            self.assertNotIn("programUsers", install.configure(install.arguments()))
        with patch.object(install.sys, "argv", ["install.py", *args, *options]):
            cfg = install.configure(install.arguments())
        self.assertEqual(cfg["programUsers"], ["fixture"])
        self.assertEqual(cfg["programPublicKey"], "a" * 64)
        self.assertNotIn("heavyLeftUsers", cfg)

    def test_program_upgrade_is_explicit_idempotent_and_keeps_other_grants(self):
        options = self.program_options()
        cfg = {"users": ["other", "fixture"], "programUsers": ["other"],
               "programPublicKey": "a" * 64, "heavyLeftUsers": ["other"],
               "certificate": "/run/credentials/arena-agent.service/cert.pem"}
        original = json.dumps(cfg)
        install.CONFIG.write_text(original)
        install.CONFIG.chmod(0o640)
        self.run_with("--upgrade", *options, "--check")
        self.assertEqual(install.CONFIG.read_text(), original)
        self.assertEqual(install.invoke.call_args.args[-1], "--check-config")
        self.assertEqual(install.BIN.read_bytes(), b"previous")
        for _ in range(2):
            self.run_with("--upgrade", *options)
        cfg["programUsers"].append("fixture")
        self.assertEqual(json.loads(install.CONFIG.read_text()), cfg)
        self.assertEqual(install.CONFIG.stat().st_mode & 0o777, 0o640)
        self.assertEqual(install.DROP.read_text(), "unchanged")

    def test_program_upgrade_restores_original_config_if_restart_fails(self):
        options = self.program_options()
        original = b'{"users":["fixture"]}\n'
        install.CONFIG.write_bytes(original)
        def reject(*args):
            if "is-active" in args:
                raise subprocess.CalledProcessError(1, "fixture")
        install.invoke.side_effect = reject
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_with("--upgrade", *options)
        self.assertEqual(install.CONFIG.read_bytes(), original)
        self.assertEqual(install.BIN.read_bytes(), b"previous")
        self.assertFalse(install.STATE.exists())

    def test_invalid_program_grants_cannot_change_the_installation(self):
        options = self.program_options()
        for users, uid, key, old_key in [
            (["other"], 1001, "a" * 64, ""), (["fixture"], 0, "a" * 64, ""),
            (["fixture"], 1001, "a" * 64, "b" * 64), (["fixture"], 1001, "A" * 64, ""),
            (["fixture"], 1001, "a" * 32, ""), (["fixture"], 1001, "0" * 64, ""),
            (["fixture"], 1001, "x" * 64, ""),
        ]:
            with self.subTest(users=users, uid=uid, old_key=bool(old_key)):
                self.public.write_text(key)
                self.account.pw_uid = uid
                cfg = json.dumps({"users": users, "programPublicKey": old_key})
                install.CONFIG.write_text(cfg)
                with self.assertRaises(ValueError):
                    self.run_with("--upgrade", *options)
                self.assertEqual(install.CONFIG.read_text(), cfg)
                self.assertEqual(install.BIN.read_bytes(), b"previous")
                self.assertFalse(install.STATE.exists())
