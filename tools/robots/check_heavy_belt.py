#!/usr/bin/env python3
"""Check remote belt-driven base motion in actual Webots; no native control/CAN."""
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def main():
    directory = Path(tempfile.mkdtemp(prefix='heavy-belt-'))
    for p in ('protos', 'worlds', 'controllers/check'):
        (directory / p).mkdir(parents=True, exist_ok=True)
    source = ROOT / 'assets/robots/assembly27/1.0.5/model/Heavy.proto'
    text = source.read_text()
    for match in list(re.finditer(r'DEF \w+_VISUAL Group\s*\{', text))[::-1]:
        end, depth = match.end(), 1
        while depth:
            depth += (text[end] == '{') - (text[end] == '}')
            end += 1
        text = text[:match.end()] + '}' + text[end:]
    text = text.replace('physics Physics { density -1 mass 20 }', 'physics NULL')
    (directory / 'protos/Heavy.proto').write_text(text)
    (directory / 'worlds/check.wbt').write_text('''#VRML_SIM R2025a utf8
EXTERNPROTO "../protos/Heavy.proto"
WorldInfo { gravity 0 basicTimeStep 4 coordinateSystem "ENU" }
Viewpoint { position 1 -2 1 }
DEF ROBOT Heavy { translation 0 0 0 controller "check" supervisor TRUE }
''')
    (directory / 'controllers/check/check.py').write_text('''from controller import Supervisor, Motor
import json, math
from pathlib import Path
s=Supervisor(); robot=s.getSelf()
for i in range(s.getNumberOfDevices()):
 d=s.getDeviceByIndex(i)
 if isinstance(d,Motor): d.setPosition(0)
def steps():
 for _ in range(500): s.step(4)
def point(node): return node.getPosition()
def distance(a,b): return math.sqrt(sum((x-y)**2 for x,y in zip(a,b)))
steps(); results={}
for side in ('left','right'):
 prefix='ARM_'+side.upper()
 fixed=robot.getFromProtoDef(prefix+'_BASE_DRIVE_VISUAL').getParentNode()
 base=robot.getFromProtoDef(prefix+'_BASE_LINK')
 shoulder=robot.getFromProtoDef(prefix+'_SHOULDER_LINK')
 elbow=robot.getFromProtoDef(prefix+'_ELBOW_LINK')
 motor0=point(fixed); output0=point(base); elbow0=point(elbow)
 assert .107<distance(motor0,output0)<.109
 m=s.getDevice('arm_'+side+'_base'); m.setPosition(.2); steps()
 assert distance(motor0,point(fixed))<1e-7
 assert distance(output0,point(base))<1e-6
 assert distance(elbow0,point(elbow))>.04
 sensor=s.getDevice('arm_'+side+'_base_sensor'); sensor.enable(4); steps()
 assert abs(sensor.getValue()-.2)<.002
 base_rotation=base.getOrientation(); before=point(elbow)
 s.getDevice('arm_'+side+'_shoulder').setPosition(.2); steps()
 assert max(abs(a-b) for a,b in zip(base_rotation,base.getOrientation()))<1e-5
 assert distance(before,point(elbow))>.04
 assert distance(motor0,point(fixed))<1e-7
 results[side]={'motor_to_output_m':distance(motor0,output0),'base_output_rad':sensor.getValue(),'motor_fixed':True,'shoulder_independent':True}
 s.getDevice('arm_'+side+'_shoulder').setPosition(0); m.setPosition(0); steps()
results['passed']=True
(Path(__file__).resolve().parents[2]/'report.json').write_text(json.dumps(results,indent=2))
s.simulationQuit(0)
''')
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    with (directory / 'webots.log').open('w') as log:
        process = subprocess.Popen(['/usr/local/webots/webots', '--batch', '--mode=fast', '--no-rendering',
                                    '--stdout', '--stderr', '--port=' + str(port), str(directory / 'worlds/check.wbt')],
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
