from pathlib import Path
import tempfile
import unittest
from uuid import UUID

from render import render


class PeerConfigTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def config(self, **options):
        render(self.root, "arena.example", UUID(int=1), **options)
        return (self.root / "conf/accounts.env").read_text().splitlines()

    def test_existing_site_settings_still_work(self):
        self.assertFalse(any(line.startswith("ARENA_PEER_INTERFACE") for line in self.config()))
        lines = self.config(peer_interface="eth0", peer_tailscale=True, peer_tcp="192.168.1.20:17984")
        self.assertIn("ARENA_PEER_INTERFACE=eth0", lines)
        self.assertIn("ARENA_PEER_TAILSCALE=1", lines)
        self.assertIn("ARENA_PEER_TCP=192.168.1.20:17984", lines)
        self.assertFalse(any(line.startswith("ARENA_PEER_INTERFACES=") for line in lines))

    def test_extra_names_preserve_primary_and_legacy_options(self):
        lines = self.config(peer_interface="wlan0", peer_interfaces="wg0,tun1,wg0", peer_tailscale=True)
        self.assertIn("ARENA_PEER_INTERFACE=wlan0", lines)
        self.assertIn("ARENA_PEER_TAILSCALE=1", lines)
        self.assertIn("ARENA_PEER_INTERFACES=wg0,tun1", lines)
        lines = self.config(peer_interfaces="tailscale0,wg0")
        self.assertIn("ARENA_PEER_INTERFACES=tailscale0,wg0", lines)
        self.assertFalse(any(line.startswith(("ARENA_PEER_INTERFACE=", "ARENA_PEER_TAILSCALE="))
                             for line in lines))

    def test_invalid_lists_never_replace_existing_settings(self):
        expected = self.config(peer_interfaces="wg0")
        for invalid in (",wg0", "wg0,", "wg0,,tun0", "wg0, tun0", "wg*", "wg/0",
                        "wg0\nOTHER=1", ".", "..", "a" * 16, "lo", "br-test", "veth1",
                        "docker0", "virbr0", "podman0"):
            with self.subTest(invalid=invalid):
                with self.assertRaises(ValueError):
                    self.config(peer_interfaces=invalid)
                self.assertEqual((self.root / "conf/accounts.env").read_text().splitlines(), expected)
