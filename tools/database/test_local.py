"""Local database startup checks; Docker calls are mocked, no real data is changed."""
import importlib.util
import json
from pathlib import Path
import socket
import struct
import threading
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('local_database', Path(__file__).with_name('local.py'))
local = importlib.util.module_from_spec(spec)
spec.loader.exec_module(local)


class Tests(unittest.TestCase):
    def test_real_host_postgres_handshake(self):
        with socket.socket() as server:
            server.bind(('127.0.0.1', 0))
            server.listen()
            requests = []
            def reply():
                with server.accept()[0] as stream:
                    requests.append(stream.recv(8))
                    stream.sendall(b'N')
            thread = threading.Thread(target=reply)
            thread.start()
            with patch.object(local, 'PORT', str(server.getsockname()[1])):
                self.assertTrue(local.host_ready())
            thread.join(timeout=1)
            self.assertEqual(requests, [struct.pack('!II', 8, 80877103)])

    def test_listening_but_wrong_service_is_not_ready(self):
        with patch.object(local.socket, 'create_connection') as connect:
            connect.return_value.__enter__.return_value.recv.return_value = b'X'
            self.assertFalse(local.host_ready())
        with patch.object(local.socket, 'create_connection', side_effect=TimeoutError):
            self.assertFalse(local.host_ready())

    def test_host_network_binds_only_loopback_and_keeps_volume(self):
        with patch.object(local.subprocess, 'run') as run:
            local.create(Path('/fixture/credentials'), 'sha256:pinned')
        command = run.call_args.args[0]
        self.assertEqual(command[command.index('--network')+1], 'host')
        self.assertEqual(command[command.index('--volume')+1], 'arena-postgres-data:/var/lib/postgresql/data')
        self.assertEqual(command[-6:], ['sha256:pinned', 'postgres', '-p', '15432', '-c', 'listen_addresses=127.0.0.1'])
        self.assertNotIn('--publish', command)

    def info(self, volume='arena-postgres-data'):
        return json.dumps({'network':'bridge','image':'sha256:pinned',
                           'mounts':[{'Type':'volume','Name':volume,'Destination':'/var/lib/postgresql/data'}]})

    def test_migration_preserves_original_container_and_pinned_image(self):
        with patch.object(local, 'own_container', return_value=True), patch.object(local.subprocess, 'check_output', return_value=self.info()), patch.object(local.subprocess, 'run') as run, patch.object(local, 'create') as create, patch.object(local, 'host_ready', return_value=True):
            local.start(Path('/fixture/credentials'))
            create.assert_called_once_with(Path('/fixture/credentials'), 'sha256:pinned')
            self.assertEqual(run.call_args_list[0].args[0], ['docker','stop','arena-postgres'])
            self.assertEqual(run.call_args_list[1].args[0][:3], ['docker','rename','arena-postgres'])
            self.assertFalse(any('rm' in c.args[0] for c in run.call_args_list))

    def test_unexpected_volume_is_not_migrated(self):
        with patch.object(local, 'own_container', return_value=True), patch.object(local.subprocess, 'check_output', return_value=self.info('foreign')), patch.object(local.subprocess, 'run') as run:
            with self.assertRaisesRegex(RuntimeError,'数据卷'):
                local.start(Path('/fixture/credentials'))
            run.assert_not_called()

    def test_failed_migration_restores_backup(self):
        with patch.object(local, 'own_container', return_value=True), patch.object(local.subprocess, 'check_output', return_value=self.info()), patch.object(local.subprocess, 'run'), patch.object(local, 'create', side_effect=RuntimeError('fixture')), patch.object(local, 'restore') as restore:
            with self.assertRaisesRegex(RuntimeError,'fixture'):
                local.start(Path('/fixture/credentials'))
            self.assertTrue(restore.call_args.args[0].startswith('arena-postgres-bridge-backup-'))

    def test_restore_never_removes_a_volume(self):
        with patch.object(local, 'own_container', return_value=True), patch.object(local.subprocess, 'run') as run:
            local.restore('fixture-backup')
        self.assertEqual(run.call_args_list[0].args[0], ['docker','rm','--force','arena-postgres'])
        self.assertEqual(run.call_args_list[1].args[0], ['docker','rename','fixture-backup','arena-postgres'])

    def test_host_readiness_deadline_is_bounded(self):
        info=json.dumps({'network':'host','image':'sha256:pinned','mounts':[]})
        with patch.object(local,'own_container',return_value=True), patch.object(local.subprocess,'check_output',return_value=info), patch.object(local.subprocess,'run'), patch.object(local,'host_ready',return_value=False), patch.object(local.time,'monotonic',side_effect=[0.,0.,11.]), patch.object(local.time,'sleep'):
            with self.assertRaisesRegex(RuntimeError,'宿主机连接未就绪'):
                local.start(Path('/fixture/credentials'))


if __name__ == '__main__':
    unittest.main()
