"""Synthetic foreground console. Never opens a device, socket or real TTY."""
from contextlib import nullcontext
import termios
import unittest
from unittest.mock import Mock, call, patch

from arena_bench import local


class OperatorTests(unittest.TestCase):
    def setUp(self):
        def replace(name, **kwargs):
            p = patch.object(local, name, **kwargs)
            self.addCleanup(p.stop)
            return p.start()

        self.input = replace("sys").stdin
        self.input.fileno.return_value = 42
        self.os = replace("os")
        self.os.isatty.return_value = True
        self.os.tcgetpgrp.return_value = self.os.getpgrp.return_value = 10
        self.os.getenv.return_value = None
        self.io = replace("termios", ICANON=termios.ICANON, TCSANOW=termios.TCSANOW,
                          TCIFLUSH=termios.TCIFLUSH, TCSAFLUSH=termios.TCSAFLUSH)
        self.mode = [0, 0, 0, termios.ICANON | termios.ISIG]
        self.io.tcgetattr = Mock(return_value=self.mode)
        self.io.tcsetattr = Mock()
        self.io.tcflush = Mock()
        self.tty = replace("tty")
        self.select = replace("select").select
        self.select.return_value = ([42], [], [])
        self.clock = replace("time")
        self.listen = replace("_listening", return_value=nullcontext())
        self.receiver = replace("Terminal").return_value
        self.receiver.reservation.return_value = "synthetic"
        self.receiver.approve.return_value = True
        self.output = replace("print", create=True)

    def test_no_foreground_or_remote_shell_cannot_even_listen(self):
        for field in ["isatty", "tcgetpgrp", "getenv"]:
            with self.subTest(field=field):
                method = getattr(self.os, field)
                old, method.return_value = method.return_value, {"isatty": False, "tcgetpgrp": 1, "getenv": "set"}[field]
                with self.assertRaises(ValueError), local.supervised_bench([]):
                    self.fail("unexpected startup")
                method.return_value = old
        self.mode[3] = 0
        with self.assertRaises(ValueError), local.supervised_bench([]):
            self.fail("non-canonical terminal could approve")
        self.listen.assert_not_called()

    def test_cancel_and_expired_input_never_enter_the_bench(self):
        self.receiver.reservation.side_effect = [None, "old", None]
        self.receiver.approve.return_value = False
        self.os.read.side_effect = [b"123abc\n", b"deadbe\n", b"Q\n"]
        with self.assertRaises(EOFError), local.supervised_bench([]):
            self.fail("expired approval started the bench")
        self.receiver.approve.assert_called_once_with("old", "deadbe")
        self.receiver.check.assert_not_called()
        self.tty.setcbreak.assert_not_called()
        self.assertEqual(self.io.tcflush.call_count, 2)
        self.assertNotIn("deadbe", str(self.output.mock_calls))

    def test_stop_during_preparation_restores_console_without_entering_loop(self):
        for key in (b" ", b"\x1b", b"\x03", b""):
            with self.subTest(stop=key):
                self.os.read.side_effect = [b"012abc\n", key]
                with self.assertRaises(KeyboardInterrupt), local.supervised_bench([]):
                    self.fail("a queued stop did not prevent startup")
                self.receiver.stopping.assert_called()
                self.receiver.finished.assert_called_with(False)
                self.io.tcsetattr.assert_called_with(42, termios.TCSAFLUSH, self.mode)
        self.receiver.check.assert_not_called()

    def test_no_motion_from_keys_and_loss_of_foreground_stops_checks(self):
        self.os.read.side_effect = [b"012abc\n", b"T", b"1,2,3\nHLAD+-", b" "]
        with local.supervised_bench([]) as panel:
            self.receiver.approve.assert_called_once_with("synthetic", "012abc")
            self.tty.setcbreak.assert_called_once_with(42, termios.TCSANOW)
            self.assertEqual(panel.keys(0), b"")
            self.assertEqual(panel.keys(.005), b" ")
            self.os.tcgetpgrp.return_value = 20
            with self.assertRaises(RuntimeError):
                panel.check()
        self.assertEqual(self.select.call_args_list[-1], call([42], [], [], .005))
        self.receiver.finished.assert_called_once_with(False)
        self.clock.sleep.assert_called_once_with(5)
