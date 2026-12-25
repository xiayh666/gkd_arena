#!/usr/bin/env python3
"""Rebuild the current heavy with a fixed gimbal mount from intermediate source geometry."""
import json
import re
import shutil
import struct
from pathlib import Path

from optimize_heavy_meshes import fingerprint

ROOT = Path(__file__).resolve().parents[2]


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')


def build():
    old = ROOT / 'assets/robots/assembly27/1.0.3/model'
    new = ROOT / 'assets/robots/assembly27/1.0.4/model'
    new.mkdir(parents=True, exist_ok=True)
    text = (old / 'Heavy.proto').read_text()
    marker = text.index('name "gimbal_yaw"')
    start = text.rfind('HingeJoint {', 0, marker)
    endpoint = text.index('endPoint DEF YAW_LINK Solid', marker)
    depth = 1
    end = text.index('{', start) + 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    # Remove only the joint wrapper/device; the Solid remains rigidly attached
    # to its parent and retains the pitch joint, geometry, mass and collision.
    fixed = text[endpoint + len('endPoint '):end - 1]
    text = text[:start] + fixed + text[end:]
    text = text.replace('PROTO Heavy [', 'PROTO HeavyFixedYaw [')
    text = text.replace('DEF YAW_LINK Solid', 'DEF GIMBAL_MOUNT Solid')
    text = text.replace('name "yaw"', 'name "gimbal_mount"')
    text = text.replace('DEF YAW_VISUAL Group', 'DEF GIMBAL_MOUNT_VISUAL Group')
    text = re.sub(r'url \[ "([^"]+)" \]', r'url [ "../../1.0.3/model/\1" ]', text)
    (new / 'HeavyFixedYaw.proto').write_text(text)
    assert '"gimbal_yaw"' not in text and '"gimbal_yaw_sensor"' not in text
    assert text.count('RotationalMotor {') == 13

    public = ROOT / 'frontend/public/assets/robots'
    data = (public / 'heavy-1.0.3.glb').read_bytes()
    length = struct.unpack_from('<I', data, 12)[0]
    gltf = json.loads(data[20:20 + length])
    rename = {'yaw': 'gimbal_mount', 'yaw_visual': 'gimbal_mount_visual'}
    for group in ('nodes', 'meshes', 'materials'):
        for entry in gltf[group]:
            entry['name'] = rename.get(entry.get('name'), entry.get('name', ''))
    encoded = json.dumps(gltf, separators=(',', ':')).encode()
    encoded += b' ' * (-len(encoded) % 4)
    tail = data[20 + length:]
    result = struct.pack('<III', 0x46546c67, 2, 20 + len(encoded) + len(tail))
    result += struct.pack('<II', len(encoded), 0x4e4f534a) + encoded + tail
    assert tail == result[20 + len(encoded):]  # Vertex/index bytes unchanged.
    (public / 'heavy-1.0.4.glb').write_bytes(result)
    edges = json.loads((public / 'heavy-1.0.3-edges.json').read_text())
    edges['gimbal_mount_visual'] = edges.pop('yaw_visual')
    save(public / 'heavy-1.0.4-edges.json', edges)
    for suffix in ('-edges.bin', '.webp'):
        shutil.copy2(public / ('heavy-1.0.3' + suffix), public / ('heavy-1.0.4' + suffix))

    manifest = json.loads((old / 'Heavy.editor.json').read_text())
    manifest['prototype_fingerprint'] = fingerprint(text.encode())
    manifest['model_revision'] = manifest['prototype_fingerprint']
    manifest['glb_fingerprint'] = fingerprint(result)
    manifest['mesh_fingerprints'] = {'../../1.0.3/model/' + k: v for k, v in manifest['mesh_fingerprints'].items()}
    visual = manifest['visual']
    visual['url'] = '/assets/robots/heavy-1.0.4.glb'
    visual['poster'] = '/assets/robots/heavy-1.0.4.webp'
    visual['model_revision'] = manifest['model_revision']
    visual['nodes'] = [rename.get(n, n) for n in visual['nodes']]
    # Part meshes are normally filled from GLB during registration.
    if 'part_meshes' in visual:
        visual['part_meshes']['gimbal_mount'] = ['gimbal_mount_visual']
        visual['part_meshes'].pop('yaw', None)
    save(new / 'HeavyFixedYaw.editor.json', manifest)
    definition = json.loads((ROOT / 'configs/robots/assembly27.json').read_text())
    definition['version'] = '1.0.4'
    definition['model']['prototype'] = '../../assets/robots/assembly27/1.0.4/model/HeavyFixedYaw.proto'
    devices = definition['hardware']['devices']
    devices['joints'] = [j for j in devices['joints'] if j != 'gimbal_yaw']
    devices['motors'] = [m for m in devices['motors'] if m['joint'] != 'gimbal_yaw']
    for mount in definition['read_only_mounts']:
        if mount['target'] == '/opt/robot/heavy/config.json':
            mount['source'] = '../../controllers/heavy/configs/simulation-no-yaw.json'
    save(ROOT / 'configs/robots/assembly27.json', definition)
    print('heavy 1.0.4: 13 motors, fixed gimbal mount, pitch preserved; geometry bytes unchanged')


if __name__ == '__main__':
    build()
