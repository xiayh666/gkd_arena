"""Focused shutdown checks; no formal services, Docker or simulations are stopped."""
import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).parent))
spec = importlib.util.spec_from_file_location('launcher_stop', Path(__file__).with_name('stop.py'))
stop = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stop)


class ShutdownTests(unittest.TestCase):
    # 停止失败时不能关闭数据库或其他进程，保留排查入口。
    def test_scene_failure_preserves_services(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(stop, 'STATE', Path(directory)), patch.object(sys, 'argv', ['stop.py']), patch.object(stop, 'service_pid', side_effect=[(1, '1'), None]), patch.object(stop, 'listening', return_value=False), patch.object(stop, 'backend_ready', return_value=True), patch.object(stop, 'stop_scene', side_effect=RuntimeError('fixture')), patch.object(stop, 'terminate') as terminate, patch.object(stop.subprocess, 'run') as run:
            with self.assertRaisesRegex(RuntimeError, 'fixture'):
                stop.main()
            terminate.assert_not_called()
            run.assert_not_called()

    # 已关闭状态可以重复执行，且数据库关闭使用既有保留数据入口。
    def test_repeated_shutdown(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(stop, 'STATE', Path(directory)), patch.object(sys, 'argv', ['stop.py']), patch.object(stop, 'service_pid', return_value=None), patch.object(stop, 'listening', return_value=False), patch.object(stop, 'terminate') as terminate, patch.object(stop.subprocess, 'run') as run:
            stop.main()
            terminate.assert_not_called()
            self.assertEqual(run.call_args.args[0][-2:], ['tools/database/local.py', 'stop'])

    # 场景停止完成后才依次停止后端、前端和数据库。
    def test_stop_order(self):
        calls = []
        with tempfile.TemporaryDirectory() as directory, patch.object(stop, 'STATE', Path(directory)), patch.object(sys, 'argv', ['stop.py']), patch.object(stop, 'service_pid', side_effect=[(1, '1'), (2, '2')]), patch.object(stop, 'listening', return_value=False), patch.object(stop, 'backend_ready', return_value=True), patch.object(stop, 'frontend_ready', return_value=True), patch.object(stop, 'stop_scene', side_effect=lambda: calls.append('scene')), patch.object(stop, 'terminate', side_effect=lambda _, port, label: calls.append(port)), patch.object(stop.subprocess, 'run', side_effect=lambda *a, **k: calls.append('database')):
            stop.main()
            self.assertEqual(calls, ['scene', 17900, 15173, 'database'])

    # 真实子进程验证pidfd优雅退出，并拒绝进程身份已变化的信号。
    def test_pidfd_exit_and_identity(self):
        process = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
        try:
            stat = Path('/proc') / str(process.pid) / 'stat'
            started = stat.read_text().rsplit(') ', 1)[1].split()[19]
            with patch.object(stop, 'listening', return_value=False):
                with self.assertRaisesRegex(RuntimeError, '进程已变化'):
                    stop.terminate((process.pid, 'incorrect-start'), 1, 'fixture')
                self.assertIsNone(process.poll())
                stop.terminate((process.pid, started), 1, 'fixture')
                process.wait(timeout=2)
                self.assertEqual(process.returncode, -15)
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=2)


if __name__ == '__main__':
    unittest.main()
