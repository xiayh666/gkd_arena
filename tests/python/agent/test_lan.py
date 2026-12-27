"""Filesystem and service transitions only. No root, systemd unit or vehicle required."""
import json
import os
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

import lan


class AccessTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.replace(lan, 'TLS', self.root / 'certificates').mkdir(mode=0o700)
        self.replace(lan, 'DROP', self.root / 'overrides')
        self.replace(lan, 'UNIT', self.root / 'unit')
        self.replace(lan, 'BIN', self.root / 'binary')
        self.replace(lan, 'CONFIG', self.root / 'config')
        for name in ('check_address', 'systemctl', 'check_filters', 'check_tls', 'run'):
            self.enterContext(patch.object(lan, name))
        self.host = lan.address('192.168.23.80')
        self.first = lan.address('192.168.23.21')
        self.second = lan.address('fd10::b')
        self.next = lan.pending(self.host)
        self.next.write_bytes(b'new-key-placeholder')
        self.next.chmod(0o600)
        self.cert = '-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n'
        self.public = dict(schema=1, host=str(self.host), port=lan.PORT, root=self.cert, certificate=self.cert)
        self.record = self.root / 'fixture.arena-nuc.json'
        self.record.write_text(json.dumps(self.public))
        self.args = SimpleNamespace(file=self.record, action='renew', fingerprint=lan.digest(self.public),
                                    user='operator', client=self.first)

    def replace(self, target, name, value):
        self.enterContext(patch.object(target, name, value))
        return value

    def existing(self):
        lan.DROP.mkdir(mode=0o755)
        (lan.DROP/'lan.conf').write_bytes(lan.lan_config([self.first]))
        (lan.DROP/'tls.conf').write_bytes(lan.load_credentials())
        lan.UNIT.write_text('existing')
        lan.BIN.write_text('existing')
        (lan.TLS/'cert.pem').write_bytes(b'previous-cert')
        (lan.TLS/'key.pem').write_bytes(b'previous-key-placeholder')
        (lan.TLS/'key.pem').chmod(0o600)
        (lan.TLS/'public.json').write_text('previous-profile')
        base = '/run/credentials/arena-agent.service/'
        lan.CONFIG.write_text(json.dumps(dict(listen=':17904', behindTLS=False, certificate=base+'cert.pem',
                                              privateKey=base+'key.pem', users=['operator'], custom=True)))

    def accept(self, data, fingerprint, folder):
        self.assertEqual(data, self.public)
        self.assertEqual(fingerprint, self.args.fingerprint)
        leaf = folder/'leaf'
        leaf.write_text(data['certificate'])
        return self.next, leaf

    def test_canonical_single_host_only(self):
        for invalid in ('localhost', '192.168.2.1/24', '100.128.0.1', '0.0.0.0', '::1', '::ffff:192.168.0.2',
                        '192.168.01.2', 'fe80::3%en0', 'fc01:0::3', '1.1.1.1', '127.0.0.1', '10.0.0.1\nls'):
            with self.subTest(value=invalid), self.assertRaises(ValueError):
                lan.address(invalid)
        self.assertEqual(str(lan.address('100.64.0.1')), '100.64.0.1')

    def test_profiles_are_bounded_public_files_without_unknown_or_repeated_fields(self):
        self.assertEqual(lan.profile(self.record), self.public)
        for variant in (dict(schema=True), dict(port=22), dict(user='unexpected'), dict(root=self.cert+self.cert),
                        dict(password='fixture'), dict(host='::1'), dict(certificate='key')):
            self.record.write_text(json.dumps({**self.public, **variant}))
            with self.subTest(fields=list(variant)), self.assertRaises(ValueError):
                lan.profile(self.record)
        for raw in ('{"host":"other",'+json.dumps(self.public)[1:], ' '*(lan.LIMIT+1)):
            self.record.write_text(raw)
            with self.assertRaises(ValueError):
                lan.profile(self.record)
        link = self.root/'link'
        link.symlink_to(self.record)
        with self.assertRaises(OSError):
            lan.profile(link)
        with self.assertRaisesRegex(ValueError, '指纹'):
            lan.validate(self.public, '00'*32, self.root)
        lan.run.assert_not_called()

    def test_generating_a_request_preserves_the_current_key_and_reuses_pending_key(self):
        self.existing()
        lan.run.return_value = b'public-request'
        self.assertEqual(lan.request(self.host), b'public-request')
        self.assertIn('subjectAltName=IP:'+str(self.host), lan.run.call_args.args)
        self.assertNotIn('genpkey', lan.run.call_args.args)
        self.assertEqual((lan.TLS/'key.pem').read_bytes(), b'previous-key-placeholder')
        self.next.unlink()
        self.next.symlink_to(lan.TLS/'key.pem')
        with self.assertRaises(ValueError):
            lan.request(self.host)
        lan.systemctl.assert_not_called()

    def test_first_install_preflights_before_listen_and_never_overwrites_existing_setup(self):
        self.args.action = 'install'
        (self.root/'install.py').write_text('fixture')
        with patch.object(lan, 'validate', self.accept), patch.object(Path, 'cwd', return_value=self.root):
            lan.activate(self.args)
            with self.assertRaisesRegex(ValueError, '已有'):
                lan.activate(self.args)
        self.assertEqual(lan.clients(), [self.first])
        self.assertEqual(lan.run.call_count, 2)
        preflight, actual = lan.run.call_args_list
        self.assertEqual(preflight.args, actual.args+('--check',))
        self.assertEqual(actual.kwargs['umask'], 0o022)
        self.assertIn('--tls', actual.args)
        self.assertNotIn('--upgrade', actual.args)
        self.assertFalse(self.next.exists())
        self.assertEqual(lan.profile(lan.TLS/'public.json'), self.public)
        lan.check_tls.assert_called_once_with(self.public)

    def test_failed_first_install_retains_request_and_removes_only_created_state(self):
        self.args.action = 'install'

        def interrupted(_):
            lan.UNIT.write_bytes(b'partial')
            lan.CONFIG.write_bytes(b'partial')
            raise OSError('installation failed')

        with patch.object(lan, 'validate', self.accept), patch.object(lan, 'install', interrupted):
            with self.assertRaises(OSError):
                lan.activate(self.args)
        self.assertEqual(list(lan.TLS.iterdir()), [self.next])
        self.assertFalse(lan.UNIT.exists())
        self.assertFalse(lan.CONFIG.exists())
        lan.systemctl.assert_any_call('disable', '--now', lan.SERVICE)

    def test_failed_activation_restores_certificate_pair_and_keeps_retry_and_configuration(self):
        self.existing()
        previous = lan.CONFIG.read_bytes()
        lan.check_tls.side_effect = ValueError('wrong active certificate')
        with patch.object(lan, 'validate', self.accept), self.assertRaisesRegex(ValueError, 'wrong active'):
            lan.activate(self.args)
        self.assertEqual((lan.TLS/'cert.pem').read_bytes(), b'previous-cert')
        self.assertEqual((lan.TLS/'key.pem').read_bytes(), b'previous-key-placeholder')
        self.assertEqual((lan.TLS/'public.json').read_text(), 'previous-profile')
        self.assertEqual(lan.CONFIG.read_bytes(), previous)
        self.assertTrue(self.next.exists())
        self.assertEqual(lan.clients(), [self.first])
        self.assertEqual(sum(c.args[0] == 'restart' for c in lan.systemctl.call_args_list), 2)

    def test_renew_only_updates_the_pair_and_never_reinstalls_or_rewrites_grants(self):
        self.existing()
        original = [lan.UNIT, lan.BIN, lan.CONFIG, lan.DROP/'lan.conf', lan.DROP/'tls.conf']
        before = [path.read_bytes() for path in original]
        with patch.object(lan, 'validate', self.accept):
            lan.activate(self.args)
        self.assertEqual([path.read_bytes() for path in original], before)
        self.assertEqual((lan.TLS/'cert.pem').read_text(), self.cert)
        self.assertEqual(os.stat(lan.TLS/'key.pem').st_mode & 0o777, 0o600)
        self.assertFalse(self.next.exists())
        lan.run.assert_not_called()

    def test_individual_client_grants_are_idempotent_and_revoking_last_leaves_loopback(self):
        self.existing()
        lan.change_client('allow', self.first)
        self.assertNotIn('restart', [c.args[0] for c in lan.systemctl.call_args_list])
        lan.change_client('allow', self.second)
        self.assertEqual(lan.clients(), [self.first, self.second])
        lan.change_client('revoke', self.first)
        self.assertEqual(lan.clients(), [self.second])
        lan.change_client('revoke', self.second)
        self.assertEqual(lan.clients(), [])
        self.assertEqual((lan.DROP/'lan.conf').read_bytes(),
                         b'[Service]\nIPAddressDeny=any\nIPAddressAllow=localhost\n')

    def test_custom_rules_paths_and_unavailable_filters_fail_closed(self):
        self.existing()
        rules = lan.DROP/'lan.conf'
        for custom in (b'[Service]\nIPAddressAllow=any\n', rules.read_bytes().replace(b'/32', b'/24')):
            rules.write_bytes(custom)
            with self.assertRaises(ValueError):
                lan.change_client('allow', self.second)
            self.assertEqual(rules.read_bytes(), custom)
        rules.write_bytes(lan.lan_config([self.first]))
        lan.check_filters.side_effect = ValueError('unsupported')
        with self.assertRaisesRegex(ValueError, 'unsupported'):
            lan.change_client('allow', self.second)
        self.assertEqual(lan.clients(), [self.first])
        (lan.DROP/'tls.conf').write_text('custom')
        with self.assertRaisesRegex(ValueError, '自定义'):
            lan.activate(self.args)
        self.assertNotIn('restart', [c.args[0] for c in lan.systemctl.call_args_list])

    def test_failed_client_change_reinstates_exact_original_rule(self):
        self.existing()
        previous = (lan.DROP/'lan.conf').read_bytes()
        lan.check_filters.side_effect = [None, None, ValueError('inactive filter'), None]
        with self.assertRaisesRegex(ValueError, 'inactive filter'):
            lan.change_client('allow', self.second)
        self.assertEqual((lan.DROP/'lan.conf').read_bytes(), previous)
        self.assertEqual(sum(c.args[0] == 'restart' for c in lan.systemctl.call_args_list), 2)


class FilterTests(unittest.TestCase):
    @patch.object(lan.shutil, 'which', return_value='/fixture/bpftool')
    @patch.object(lan, 'run')
    def test_requires_real_ingress_and_egress_hooks_for_both_units(self, run, _):
        run.return_value = b'[{"attach_type":"cgroup_inet_ingress"}]'
        with self.assertRaisesRegex(ValueError, '双向'):
            lan.check_filters()
        run.return_value = b'[{"attach_type":"ingress"},{"attach_type":"egress"}]'
        lan.check_filters(transient=True)
        self.assertIn('--property=IPAddressDeny=any', run.call_args.args)
        lan.check_filters()
        self.assertEqual(run.call_args.args[-1], '/sys/fs/cgroup/system.slice/arena-agent.service')
