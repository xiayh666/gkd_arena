"""Loopback Webots lifecycle tests. Never start a systemd unit or a simulator."""
from contextlib import redirect_stdout
import importlib.util
from io import StringIO
from pathlib import Path
import unittest
from unittest.mock import call, patch

spec = importlib.util.spec_from_file_location('arena_desktop', Path(__file__).with_name('desktop.py'))
desktop = importlib.util.module_from_spec(spec)
spec.loader.exec_module(desktop)
BINDING = {'project': 'test', 'key': 'training', 'run': 'first'}
STATUS = {'protocol': desktop.PROTOCOL, 'binding': BINDING}


class DesktopTests(unittest.TestCase):
    def setUp(self):
        output = redirect_stdout(StringIO())
        self.addCleanup(output.__exit__, None, None, None)
        self.stdout = output.__enter__()

    def test_idle_does_not_send_a_command(self):
        with patch.object(desktop, 'desktop_request', return_value={**STATUS, 'binding': None}) as fetch:
            desktop.stop_webots()
        fetch.assert_called_once_with('status')
        self.assertIn('没有运行', self.stdout.getvalue())

    def test_only_stop_the_original_run_and_wait_for_completion(self):
        responses = [
            STATUS, {'id': 'op', 'state': 'queued'},
            {'id': 'op', 'state': 'running'}, {'id': 'op', 'state': 'completed'},
        ]
        with patch.object(desktop.time, 'sleep'), patch.object(desktop, 'desktop_request', side_effect=responses) as fetch:
            desktop.stop_webots()
        self.assertEqual(fetch.call_args_list, [
            call('status'), call('scene/stop', run='first', method='POST'),
            call('operations/op', run='first'), call('operations/op', run='first'),
        ])
        self.assertIn('test / training', self.stdout.getvalue())

    def test_no_retries_when_service_rejects_the_original_run(self):
        with patch.object(desktop, 'desktop_request', side_effect=[STATUS, RuntimeError('changed')]) as fetch:
            with self.assertRaisesRegex(RuntimeError, 'changed'):
                desktop.stop_webots()
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(self.stdout.getvalue(), '')

    def test_fail_closed_if_binding_is_incomplete_or_protocol_is_wrong(self):
        for data in [dict(STATUS, protocol='other'), dict(STATUS, binding={}), {'protocol': desktop.PROTOCOL}]:
            with patch.object(desktop, 'desktop_request', return_value=data) as fetch:
                with self.assertRaises(RuntimeError):
                    desktop.stop_webots()
            fetch.assert_called_once_with('status')

    def test_does_not_report_success_for_failure_or_unrelated_operation(self):
        for reply in [{'id': 'op', 'state': 'failed'}, {'id': 'new', 'state': 'completed'}]:
            responses = [STATUS, {'id': 'op', 'state': 'running'}, reply]
            with patch.object(desktop.time, 'sleep'), patch.object(desktop, 'desktop_request', side_effect=responses):
                with self.assertRaises(RuntimeError):
                    desktop.stop_webots()
        self.assertEqual(self.stdout.getvalue(), '')


if __name__ == '__main__':
    unittest.main()
