"""The non-interactive parts of the one-shot installer use synthetic archives only."""
from contextlib import nullcontext, redirect_stderr, redirect_stdout
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

import enroll
import lan


class EnrollmentTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        for key in ('TLS', 'DROP', 'BIN', 'UNIT', 'CONFIG'):
            self.enterContext(patch.object(lan, key, self.root/key))
        lan.TLS.mkdir(mode=0o700)
        for name in ('run', 'check_address', 'check_tls', 'check_filters', 'systemctl', 'known_installation'):
            self.enterContext(patch.object(lan, name))
        self.enterContext(patch.object(enroll.pwd, 'getpwnam', return_value=SimpleNamespace(pw_uid=1000)))
        self.enterContext(patch.dict(os.environ, {'SUDO_USER': 'operator'}))
        self.enterContext(patch.object(enroll.platform, 'machine', return_value='x86_64'))
        self.host = '192.168.9.34'
        self.client = '192.168.9.17'
        self.session = f'{self.client} 4096 {self.host} 22'
        self.args = SimpleNamespace(client=None, session=self.session)
        self.settings = dict(host=self.host, action='install', user='operator', origin='http://127.0.0.1:8080',
                             allowOrigin=False, constraints='30:00')
        self.cert = '-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n'
        self.public = dict(schema=1, host=self.host, port=lan.PORT, root=self.cert, certificate=self.cert)
        self.out = self.root/'staging'
        self.out.mkdir()
        self.bundle = self.root/'demo.pyz'

    def plan(self, **changes):
        return enroll.options({**self.settings, **changes}, self.args)

    def test_requires_direct_session_and_limited_single_client(self):
        self.assertEqual(self.plan().client, lan.address(self.client))
        for value in ('', 'bad session', self.session.replace('4096', '0'), self.session.replace('4096', '65536'),
                      self.session.replace(self.host, '192.168.9.36'), self.session.replace(self.client, self.host),
                      self.session.replace(self.client, '1.1.1.1'), self.session+'x', self.session.replace(' 22', ' 2200')):
            with self.subTest(value=value), self.assertRaises(ValueError):
                enroll.options(self.settings, SimpleNamespace(session=value, client=None))
        self.args.client = lan.address('fd10::b')
        self.assertEqual(self.plan().client, self.args.client)

    def test_only_first_install_can_add_a_specific_origin_on_explicit_request(self):
        self.assertEqual(self.plan().origins, [enroll.SITE])
        self.assertEqual(self.plan(allowOrigin=True).origins, [enroll.SITE, self.settings['origin']])
        for action in ('renew', 'allow'):
            self.assertEqual(self.plan(allowOrigin=True, action=action).origins, [enroll.SITE])
        for origin in ('https://*', 'http://example.org', 'https://x/a', 'https://x?y', 'https://x/#loggedIn',
                       'http://127.0.0.1:0', 'https://user@site', 'https://x;bad', 'https://x\ncommand'):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                self.plan(origin=origin)
        for opts in (dict(action='upgrade'), dict(user='other'), dict(user='-switch')):
            with self.subTest(opts=opts), self.assertRaises(ValueError):
                self.plan(**opts)
        enroll.pwd.getpwnam.return_value = SimpleNamespace(pw_uid=0)
        with self.assertRaises(ValueError):
            self.plan()

    def archive(self, *, append=(), omit=(), link=None, empty=None):
        data = io.BytesIO()
        with tarfile.open(fileobj=data, mode='w:gz') as archive:
            names = sorted(enroll.FILES-set(omit)) + list(append)
            for name in names:
                item = tarfile.TarInfo('arena-agent-linux-amd64/'+name)
                value = b'' if name == empty else name.encode('ascii')
                if name == link:
                    item.type = tarfile.SYMTYPE
                    item.linkname = '../other'
                    value = b''
                item.size = len(value)
                archive.addfile(item, io.BytesIO(value))
        raw = data.getvalue()
        return raw, dict(arch='amd64', size=len(raw), sha256=hashlib.sha256(raw).hexdigest(),
                         binary=hashlib.sha256(b'arena-agent').hexdigest(), source='fixture')

    def test_exact_package_paths_and_digests_are_checked_before_use(self):
        raw, meta = self.archive()
        enroll.extract(raw, meta, self.out)
        self.assertEqual({p.name for p in self.out.iterdir()}, enroll.FILES)
        self.assertEqual((self.out/'arena-agent').stat().st_mode & 0o777, 0o700)
        for change in (dict(arch='arm64'), dict(binary='a'*64), dict(sha256='0'*64), dict(size=1)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                enroll.extract(raw, {**meta, **change}, self.out)
        for change in (dict(append=['../other']), dict(append=['install.py']), dict(omit=['README.md']),
                       dict(link='install.py'), dict(empty='arena-agent')):
            with self.subTest(change=change), self.assertRaises(ValueError):
                enroll.extract(*self.archive(**change), self.out)
        self.assertFalse((self.root/'other').exists())
        lan.run.assert_not_called()

    def write_zip(self, settings, files):
        with zipfile.ZipFile(self.bundle, 'w') as bundle:
            bundle.writestr('setup.json', json.dumps(settings))
            for name, value in files.items():
                bundle.writestr(name, value)

    def test_declining_or_repeating_an_install_cannot_issue_or_activate(self):
        raw, meta = self.archive()
        self.write_zip({**self.settings, 'package': meta}, {'agent.tar.gz': raw})
        with patch.object(sys, 'argv', [str(self.bundle), '--session', self.session]), \
                patch.object(lan, 'maintenance', return_value=nullcontext()), \
                patch('builtins.input', return_value='') as confirm, patch.object(enroll, 'perform') as perform, \
                redirect_stderr(io.StringIO()), redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(ValueError, '取消'):
                enroll.main()
            confirm.assert_called_once()
            lan.CONFIG.write_text('leave alone')
            with self.assertRaisesRegex(ValueError, '已有'):
                enroll.main()
            confirm.assert_called_once()
            perform.assert_not_called()
        self.assertEqual(lan.CONFIG.read_text(), 'leave alone')
        self.assertEqual(list(lan.TLS.iterdir()), [])
        lan.systemctl.assert_not_called()

    def test_permission_requires_a_live_matching_service_even_when_reusing_an_old_public_record(self):
        plan = self.plan(action='allow')
        cert = lan.TLS/'cert.pem'
        cert.write_text(self.cert)
        self.write_zip(self.settings, {})
        with zipfile.ZipFile(self.bundle) as bundle, self.assertRaisesRegex(ValueError, '缺少'):
            enroll.prepare(plan, bundle, self.settings, self.out)
        self.write_zip(self.settings, {'public.json': json.dumps(self.public)})
        with zipfile.ZipFile(self.bundle) as bundle:
            cert.write_text(self.cert.replace('AQID', 'BAUG'))
            with self.assertRaisesRegex(ValueError, '证书已更改'):
                enroll.prepare(plan, bundle, self.settings, self.out)
            cert.write_text(self.cert)
            lan.check_tls.side_effect = ValueError('service unavailable')
            with self.assertRaisesRegex(ValueError, 'service unavailable'):
                enroll.prepare(plan, bundle, self.settings, self.out)
            lan.check_tls.side_effect = None
            self.assertEqual(enroll.prepare(plan, bundle, self.settings, self.out), self.public)
            self.assertFalse((lan.TLS/'public.json').exists())
            (lan.TLS/'public.json').write_text(json.dumps({**self.public, 'root': self.cert.replace('AQID', 'BAUG')}))
            with self.assertRaisesRegex(ValueError, '根证书'):
                enroll.prepare(plan, bundle, self.settings, self.out)
        lan.systemctl.assert_not_called()

    def test_grant_reuses_saved_record_and_only_changes_one_client_after_confirmation(self):
        record = lan.TLS/'public.json'
        record.write_text(json.dumps(self.public))
        (lan.TLS/'cert.pem').write_text(self.cert)
        self.write_zip({**self.settings, 'action': 'allow'}, {})
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch.object(sys, 'argv', [str(self.bundle), '--session', self.session, '--fragment']), \
                patch.object(lan, 'maintenance', return_value=nullcontext()), \
                patch('builtins.input', return_value='y'), patch.object(enroll, 'issue') as issue, \
                patch.object(lan, 'change_client') as change, redirect_stderr(stderr), redirect_stdout(stdout):
            enroll.main()
            issue.assert_not_called()
            change.assert_called_once_with('allow', lan.address(self.client))
        self.assertIn(self.client, stderr.getvalue())
        self.assertIn(lan.display_digest(self.public), stderr.getvalue())
        self.assertEqual(stdout.getvalue(), f'#nuc-v1={self.host}~AQID~AQID\n')
        self.assertEqual(lan.profile(record), self.public)

    def test_renew_uses_activation_without_granting_a_client_or_replacing_the_install(self):
        plan = self.plan(action='renew')
        cwd = Path.cwd()
        with patch.object(enroll, 'issue', return_value=self.public) as issue, \
                patch.object(lan, 'activate', side_effect=ValueError('not activated')), \
                patch.object(lan, 'change_client') as change:
            with self.assertRaisesRegex(ValueError, 'not activated'):
                enroll.perform(plan, self.out, None)
            issue.assert_called_once_with(plan.host, plan.constraints, self.out)
            change.assert_not_called()
        self.assertEqual(Path.cwd(), cwd)
        self.assertEqual(plan.fingerprint, lan.digest(self.public))
        self.assertEqual(lan.profile(plan.file), self.public)
