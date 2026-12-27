"""Exercise the launcher with a private PATH. No network programs or sudo are available."""
import base64
import hashlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import enroll


class LauncherTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.bin = self.root/'bin'
        self.bin.mkdir()
        for utility in ('mktemp', 'rmdir'):
            (self.bin/utility).symlink_to(shutil.which(utility))
        # Neither the remote command text nor the payload is evaluated.
        self.program('ssh', '''
import base64, hashlib, os, sys
from pathlib import Path
args = sys.argv[1:]
assert 'operator@'+os.environ['HOST'] == args[-2]
command = args[-1]
if 'base64 -d' in command:
    assert args[0] == '-T'
    raw = base64.b64decode(sys.stdin.buffer.read())
    Path('payload').write_bytes(raw)
    print(os.environ['LOCATION'])
elif args[0] == '-tt':
    assert hashlib.sha256(Path('payload').read_bytes()).hexdigest() in command
    assert 'cd '+os.environ['LOCATION'] in command
    assert 'sudo python3 -I setup.pyz --session "$SSH_CONNECTION" --fragment > link' in command
    Path('prompt').touch()
    sys.exit(int(os.environ['CANCEL']))
elif command == 'cat '+os.environ['LOCATION']+'/link':
    assert Path('prompt').exists()
    print(os.environ['FRAGMENT'])
else:
    sys.exit(71)
''')
        self.program('xdg-open', '''
from pathlib import Path
import sys
assert len(sys.argv) == 2
Path('opened').write_text(sys.argv[1])
''')
        self.payload = b'fixture archive only'
        self.template = Path(enroll.__file__).with_suffix('.sh').read_text()
        self.origin = 'https://arena.example'

    def program(self, name, source):
        path = self.bin/name
        path.write_text('#!'+sys.executable+' -I\n'+source)
        path.chmod(0o700)

    def launch(self, host, fragment, *, location='/tmp/arena-nuc.abcDEF09', cancel=0):
        source = self.template.replace('@HOST@', host).replace('@USER@', 'operator').replace('@ORIGIN@', self.origin)
        source = source.replace('@DIGEST@', hashlib.sha256(self.payload).hexdigest())
        source = source.replace('@PAYLOAD@', base64.b64encode(self.payload).decode('ascii'))
        script = self.root/'setup.sh'
        script.write_text(source)
        return subprocess.run(['/bin/bash', script], cwd=self.root, timeout=10, capture_output=True, text=True,
                              stdin=subprocess.DEVNULL, env=dict(PATH=str(self.bin), FRAGMENT=fragment,
                                                              HOST=host, LOCATION=location, CANCEL=str(cancel)))

    def test_only_the_expected_complete_identity_opens_the_original_site(self):
        for host in ('192.168.3.8', 'fd12::aa'):
            fragment = '#nuc-v1='+host+'~'+'a_'*324+'~'+'B-'*315
            result = self.launch(host, fragment)
            self.assertEqual(result.returncode, 0, result.stderr)
            expected = self.origin+'/devices?type=nuc'+fragment
            self.assertEqual((self.root/'opened').read_text(), expected)
            self.assertEqual((self.root/'payload').read_bytes(), self.payload)
            self.assertIn(expected, result.stdout)

    def test_unconfirmed_transfer_or_declined_install_never_opens_a_link(self):
        host = '192.168.3.8'
        fragment = '#nuc-v1='+host+'~'+'a'*600+'~'+'b'*600
        result = self.launch(host, fragment, location='unexpected')
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root/'prompt').exists())
        self.assertNotEqual(self.launch(host, fragment, cancel=1).returncode, 0)
        for value in (fragment.replace(host, '192.168.3.9'), fragment+'?url=other', fragment+'~extra',
                      fragment+'c'*1800, fragment[:-580], ''):
            with self.subTest(length=len(value)):
                self.assertNotEqual(self.launch(host, value).returncode, 0)
        self.assertFalse((self.root/'opened').exists())
