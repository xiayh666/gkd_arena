#!/usr/bin/env python3
"""Verify diagnostic passthrough and timing on a private vcan, never host hardware."""
import json
from pathlib import Path
import subprocess
import tempfile

root = Path(tempfile.mkdtemp(prefix='arena-timing-smoke-'))
library = root / 'timing.so'
subprocess.run(['cc', '-shared', '-fPIC', '-O2', '-Wall', '-Wextra', '-Werror',
    '-o', str(library), str(Path(__file__).with_name('native_timing.c')), '-ldl'], check=True)
(root / 'smoke.py').write_text('''import json, os, socket, struct, subprocess, time
from pathlib import Path
for command in [['ip','link','add','can0','type','vcan'], ['ip','link','set','can0','up']]:
    subprocess.run(command, check=True)
reader = socket.socket(socket.PF_CAN, socket.SOCK_RAW, socket.CAN_RAW)
writer = socket.socket(socket.PF_CAN, socket.SOCK_RAW, socket.CAN_RAW)
reader.bind(('can0',)); writer.bind(('can0',))
with open('/work/native-timing.bin', 'r+b') as file:
    file.seek(4); file.write(struct.pack('<I',1))
for identifier in [0x205,0x206,0x207]:
    frame = struct.pack('<IB3x8s', identifier, 8, b'abcdefgh')
    writer.send(frame)
    assert os.read(reader.fileno(),16) == frame, 'diagnostic changed returned CAN bytes'
before = time.monotonic_ns()
time.sleep(.004)
after = time.monotonic_ns()
assert 4_000_000 <= after - before < 1_000_000_000, 'monotonic time did not advance normally'
with open('/work/native-timing.bin', 'r+b') as file:
    file.seek(4); file.write(struct.pack('<I',0))
raw = Path('/work/native-timing.bin').read_bytes()
magic, _, count, size, *reads = struct.unpack_from('<4I3Q',raw)
assert magic == 0x41525431 and size == 80 and all(reads) and count > 0
calls = struct.unpack_from('<Q',raw,8184)[0]
assert calls > 0, 'clock interception missing'
event = struct.unpack_from('<9Q2I',raw,40+((count-1)%64)*size)
assert min(event[3:6]) > 2_000_000 and event[10] == 7
assert all(cpu < age for cpu,age in zip(event[6:9],event[3:6])), 'sleep was not distinguished from CPU work'
print(json.dumps({'passed':True,'original_CAN_bytes_preserved':True,'real_monotonic_clock_preserved':True,
    'can_reads':reads,'monotonic_calls':calls,'can_age_ms':[v/1e6 for v in event[3:6]],
    'thread_cpu_since_read_ms':[v/1e6 for v in event[6:9]]}))
''')
result = subprocess.run(['bwrap', '--unshare-user', '--uid', '0', '--gid', '0', '--unshare-net',
    '--cap-add', 'CAP_NET_ADMIN', '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin',
    '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64', '--proc', '/proc', '--dev', '/dev',
    '--tmpfs', '/tmp', '--bind', str(root), '/work', '--ro-bind', str(library), '/opt/timing.so',
    '--setenv', 'LD_PRELOAD', '/opt/timing.so', '--setenv', 'ARENA_NATIVE_TIMING', '1',
    '--', '/usr/bin/python3', '/work/smoke.py'], capture_output=True, text=True, timeout=15)
if result.returncode:
    raise RuntimeError(result.stderr)
report = json.loads(result.stdout)
report['evidence_directory'] = str(root)
(root / 'report.json').write_text(json.dumps(report, indent=2))
print(json.dumps(report, indent=2))
