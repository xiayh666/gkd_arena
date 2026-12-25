"""Prepare private controller mounts and an in-container Webots configuration."""
import json
from pathlib import Path
import shutil
import subprocess

out = Path(__file__).resolve().parent
ROOT = out.parents[1]
for name, path in [('gkd-heavyctrl', ROOT/'.local/heavy-build/gkd-heavyctrl'), ('gkd-roboctrl', ROOT/'.local/controllers/gkd-roboctrl'),
                   ('arena-webots',ROOT/'target/debug/arena-webots')]:
    subprocess.run(['strip','-o',out/name,path],check=True)
    (out/name).chmod(0o755)
platform = json.loads((ROOT/'configs/infantry-local.json').read_text())
for key, path in platform['catalog']['robots'].items():
    source = ROOT/'configs'/path
    robot = json.loads(source.read_text())
    for mount in robot['read_only_mounts']:
        dest = {'/opt/robot/native/roboctrl':'gkd-roboctrl',
                '/opt/robot/heavy/gkd-heavyctrl':'gkd-heavyctrl',
                '/opt/robot/fixtures':'fixtures',
                '/opt/robot/observe_can.py':'observe_can.py',
                '/opt/robot/native/config.json':'infantry-config.json',
                '/opt/robot/heavy/config.json':'heavy-config.json'}[mount['target']]
        if dest == 'fixtures':
            (out/dest).mkdir(exist_ok=True)
            shutil.copyfile(source.parent/mount['source']/'telemetry.py', out/dest/'telemetry.py')
        elif not dest.startswith('gkd-'):
            shutil.copyfile(source.parent/mount['source'],out/dest)
        mount['source'] = dest
    (out/source.name).write_text(json.dumps(robot,indent=2)+'\n')
    platform['catalog']['robots'][key] = source.name
platform['webots'].update(executable='/usr/local/webots/webots',controller='./arena-webots',headless=True)
platform['catalog']['worlds']['ordinary']='../../assets/simulation/infantry/1.0.2/worlds/ordinary.wbt'
(out/'platform.json').write_text(json.dumps(platform,indent=2)+'\n')
