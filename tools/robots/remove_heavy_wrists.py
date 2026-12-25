#!/usr/bin/env python3
"""Remove inferred wrist joints; retain their geometry rigidly on each elbow."""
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
    old = ROOT / 'assets/robots/assembly27/1.0.4/model'
    new = ROOT / 'assets/robots/assembly27/1.0.5/model'
    new.mkdir(parents=True, exist_ok=True)
    text = (old / 'HeavyFixedYaw.proto').read_text()
    for side in ('left', 'right'):
        name = 'arm_' + side + '_wrist'
        marker = text.index('name "' + name + '"')
        start = text.rfind('HingeJoint {', 0, marker)
        endpoint = text.index('endPoint DEF ' + name.upper() + '_LINK Solid', marker)
        end = text.index('{', start) + 1
        depth = 1
        while depth:
            depth += (text[end] == '{') - (text[end] == '}')
            end += 1
        fixed = text[endpoint + len('endPoint '):end - 1]
        fixed = fixed.replace(name, 'arm_' + side + '_elbow_tip')
        fixed = fixed.replace(name.upper(), 'ARM_' + side.upper() + '_ELBOW_TIP')
        fixed = fixed.replace('arm_' + side + '_elbow_tip-display-', name + '-display-')
        text = text[:start] + fixed + text[end:]
    text = text.replace('PROTO HeavyFixedYaw [', 'PROTO Heavy [')
    assert text.count('RotationalMotor {') == 11
    # Existing mesh URLs already point to shared 1.0.3 source geometry.
    (new / 'Heavy.proto').write_text(text)
    public = ROOT / 'frontend/public/assets/robots'
    data = (public / 'heavy-1.0.4.glb').read_bytes()
    length = struct.unpack_from('<I', data, 12)[0]
    gltf = json.loads(data[20:20 + length])
    nodes = gltf['nodes']
    renames = {}
    for side in ('left', 'right'):
        wrist = 'arm_' + side + '_wrist'
        wi = next(i for i, n in enumerate(nodes) if n.get('name') == wrist)
        elbow = next(n for n in nodes if n.get('name') == 'arm_' + side + '_elbow')
        mesh_index = nodes[wi]['children'][0]
        assert 'mesh' in nodes[mesh_index] and len(nodes[wi]['children']) == 1
        nodes[mesh_index]['translation'] = nodes[wi]['translation']
        elbow['children'].remove(wi)
        elbow['children'].append(mesh_index)
        nodes[wi] = {}  # Unreferenced; avoid changing all node indexes.
        renames[wrist + '_visual'] = 'arm_' + side + '_elbow_tip_visual'
    for group in ('nodes', 'meshes', 'materials'):
        for entry in gltf[group]:
            if entry.get('name') in renames:
                entry['name'] = renames[entry['name']]
    encoded = json.dumps(gltf, separators=(',', ':')).encode()
    encoded += b' ' * (-len(encoded) % 4)
    tail = data[20 + length:]
    result = struct.pack('<III', 0x46546c67, 2, 20 + len(encoded) + len(tail))
    result += struct.pack('<II', len(encoded), 0x4e4f534a) + encoded + tail
    (public / 'heavy-1.0.5.glb').write_bytes(result)
    edges = json.loads((public / 'heavy-1.0.4-edges.json').read_text())
    for a, b in renames.items():
        edges[b] = edges.pop(a)
    save(public / 'heavy-1.0.5-edges.json', edges)
    for suffix in ('-edges.bin', '.webp'):
        shutil.copy2(public / ('heavy-1.0.4' + suffix), public / ('heavy-1.0.5' + suffix))
    manifest = json.loads((old / 'HeavyFixedYaw.editor.json').read_text())
    manifest['prototype_fingerprint'] = fingerprint(text.encode())
    manifest['model_revision'] = manifest['prototype_fingerprint']
    manifest['glb_fingerprint'] = fingerprint(result)
    visual = manifest['visual']
    visual['url'] = '/assets/robots/heavy-1.0.5.glb'
    visual['poster'] = '/assets/robots/heavy-1.0.5.webp'
    visual['model_revision'] = manifest['model_revision']
    visual['nodes'] = [n for n in visual['nodes'] if not n.endswith('_wrist')]
    manifest['component_parts'] = {f'motor:arm_{side}_base_motor': [f'arm_{side}_base_drive_visual', f'arm_{side}_base_visual'] for side in ('left', 'right')}
    manifest['component_names'] = {k: v for k, v in manifest.get('component_names', {}).items() if '_wrist_' not in k}
    save(new / 'Heavy.editor.json', manifest)
    path = ROOT / 'configs/robots/assembly27.json'
    definition = json.loads(path.read_text())
    definition['version'] = '1.0.5'
    definition['model']['prototype'] = '../../assets/robots/assembly27/1.0.5/model/Heavy.proto'
    devices = definition['hardware']['devices']
    devices['joints'] = [j for j in devices['joints'] if not j.endswith('_wrist')]
    devices['motors'] = [m for m in devices['motors'] if not m['joint'].endswith('_wrist')]
    save(path, definition)
    print('heavy: 11 motors, two three-axis arms, pitch only; wrist geometry fixed to elbows')


if __name__ == '__main__':
    build()
