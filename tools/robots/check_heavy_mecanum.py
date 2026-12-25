#!/usr/bin/env python3
"""Independent gravity-on Webots contact check; no CAN, native program or lease."""
import json
import os
import re
import signal
import socket
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def main():
    directory = Path(tempfile.mkdtemp(prefix='heavy-mecanum-'))
    for path in ('protos', 'worlds', 'controllers/check', 'plugins/physics/arena_contacts'):
        (directory / path).mkdir(parents=True, exist_ok=True)
    definition_path = ROOT / 'configs/robots/assembly27.json'
    definition = json.loads(definition_path.read_text())
    source = (definition_path.parent / definition['model']['prototype']).resolve()
    text = source.read_text()
    # Test all real joint/collision/mass data without loading graphical meshes.
    for match in list(re.finditer(r'DEF \w+_VISUAL Group\s*\{', text))[::-1]:
        end, depth = match.end(), 1
        while depth:
            depth += (text[end] == '{') - (text[end] == '}')
            end += 1
        text = text[:match.end()] + '}' + text[end:]
    (directory / 'protos/Heavy.proto').write_text(text)
    plugin = directory / 'plugins/physics/arena_contacts'
    rows = []
    for wheel in definition['model']['wheel_contacts']:
        values = [*wheel['friction'], *wheel['slip'], .005, wheel['roller_angle_rad']]
        rows.append('{' + json.dumps('ROBOT_HEAVY.' + wheel['body_def']) + ',' + ','.join(map(str, values)) + '}')
    (plugin / 'field_contacts_config.h').write_text(
        'typedef struct { const char *def; double mu1,mu2,slip1,slip2,rolling,roller_angle; } WheelConfig;\n'
        '#define WHEEL_COUNT 4\nstatic const WheelConfig wheel_config[4] = {' + ','.join(rows) + '};\n')
    (plugin / 'field_contacts.c').write_text((ROOT / 'crates/arena-robot-runtime/src/field_contacts.c').read_text())
    subprocess.run(['cc', '-std=c11', '-O2', '-fPIC', '-shared', '-Wall', '-Wextra', '-Werror',
                    '-I/usr/local/webots/include', '-I/usr/local/webots/include/ode',
                    str(plugin / 'field_contacts.c'), '-o', str(plugin / 'libarena_contacts.so'), '-lm', '-lpthread'], check=True)
    (directory / 'worlds/check.wbt').write_text('''#VRML_SIM R2025a utf8
EXTERNPROTO "../protos/Heavy.proto"
WorldInfo { basicTimeStep 4 coordinateSystem "ENU" physics "arena_contacts" }
Viewpoint { position 1 -2 1 }
DEF ARENA_FIELD Solid { translation 0 0 -0.01 children [ Shape { geometry Box { size 10 10 0.02 } } ] boundingObject Box { size 10 10 0.02 } }
DEF ROBOT_HEAVY Heavy { translation 0 0 0.03 controller "check" supervisor TRUE }
''')
    (directory / 'controllers/check/check.py').write_text((Path(__file__).parent / 'mecanum_supervisor.py').read_text())
    with socket.socket() as port:
        port.bind(('127.0.0.1', 0))
        number = port.getsockname()[1]
    with (directory / 'webots.log').open('w') as log:
        process = subprocess.Popen(['/usr/local/webots/webots', '--batch', '--mode=fast', '--no-rendering',
                                    '--stdout', '--stderr', '--port=' + str(number), str(directory / 'worlds/check.wbt')],
                                   stdout=log, stderr=log, start_new_session=True)
        try:
            process.wait(timeout=60)
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                process.wait(timeout=5)
    report = json.loads((directory / 'report.json').read_text())
    assert report['passed'], report
    print(json.dumps({'directory': str(directory), **report}, indent=2))


if __name__ == '__main__':
    main()
