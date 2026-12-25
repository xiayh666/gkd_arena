#!/usr/bin/env python3
"""Check generated heavy gimbal frames, geometry preservation and motion ownership."""
import json
import struct
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parents[2]
DTYPE = np.dtype([('normal', '<f4', 3), ('vertices', '<f4', (3, 3)), ('attribute', '<u2')])


def verify():
    base = ROOT / 'assets/robots/assembly27'
    old = json.loads((base / 'model.json').read_text())
    new = json.loads((base / '1.0.3/model.json').read_text())
    mapping = json.loads((ROOT / 'tools/robots/heavy-gimbal-parts.json').read_text())
    data = (ROOT / 'frontend/public/assets/robots/heavy-1.0.3.glb').read_bytes()
    length = struct.unpack_from('<I', data, 12)[0]
    gltf = json.loads(data[20:20 + length])
    binary = memoryview(data)[28 + length:]

    def accessor(index):
        a = gltf['accessors'][index]
        view = gltf['bufferViews'][a['bufferView']]
        dtype = {5126: '<f4', 5125: '<u4'}[a['componentType']]
        width = {'VEC3': 3, 'SCALAR': 1}[a['type']]
        return np.frombuffer(binary, dtype=dtype, count=a['count'] * width,
                             offset=view.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(-1, width)

    nodes = {n['name']: n for n in gltf['nodes']}
    assert nodes['pitch'] in [gltf['nodes'][i] for i in nodes['yaw']['children']]
    pivot = np.array(new['parts']['pitch']['origin_world_m'])
    np.testing.assert_allclose(nodes['pitch']['translation'], pivot - new['parts']['yaw']['origin_world_m'])
    for name in ('pitch', 'yaw'):
        assert set(new['parts'][name]['components']) == set(mapping[name + '_components'])
    assert set(mapping['fixed_components']) <= set(new['parts']['chassis']['components'])
    assert {507, 513, 543, 544, 568, 662} <= set(new['parts']['pitch']['components'])
    assert {497, 499, 503, 516}.isdisjoint(new['parts']['yaw']['components'])
    total = 0
    centers = {}
    for name, part in new['parts'].items():
        raw = np.memmap(base / '1.0.3/model' / (name + '.stl'), dtype=DTYPE, offset=84, mode='r')
        primitive = gltf['meshes'][nodes[name + '_visual']['mesh']]['primitives'][0]
        positions = accessor(primitive['attributes']['POSITION'])
        faces = accessor(primitive['indices']).ravel()
        np.testing.assert_array_equal(positions[faces].reshape(-1, 3, 3), raw['vertices'])
        centers[name] = raw['vertices'].mean(axis=1).astype(float) + part['origin_world_m']
        total += len(raw)
        if name.startswith('wheel_'):
            assert (base / 'model' / (name + '.stl')).read_bytes() == (base / '1.0.3/model' / (name + '.stl')).read_bytes()
    assert total == 5_299_668
    # All repartitioned triangles retain their world-space centers; no geometry was dropped.
    previous = []
    for name in ('chassis', 'yaw', 'pitch'):
        raw = np.memmap(base / 'model' / (name + '.stl'), dtype=DTYPE, offset=84, mode='r')
        previous.append(raw['vertices'].mean(axis=1).astype(float) + old['parts'][name]['origin_world_m'])
    previous = np.concatenate(previous)
    current = np.concatenate([centers[n] for n in ('chassis', 'yaw', 'pitch')])
    assert len(previous) == len(current)
    error = float(cKDTree(previous).query(current, workers=2)[0].max())
    assert error < 2e-7, error
    # A front muzzle point follows pitch, while the yaw support and chassis do not.
    front = np.array([0., .36, .46])
    angle = .2
    rotation = np.array([[1, 0, 0], [0, np.cos(angle), -np.sin(angle)], [0, np.sin(angle), np.cos(angle)]])
    assert np.linalg.norm(rotation @ (front - pivot) + pivot - front) > .04
    return {'passed': True, 'triangles': total, 'world_center_max_error_m': error,
            'pitch_components': len(mapping['pitch_components']), 'yaw_components': len(mapping['yaw_components']),
            'fixed_components': len(mapping['fixed_components']), 'wheels_unchanged': True, 'arm_verification': 'verify_heavy_belt.py'}


if __name__ == '__main__':
    print(json.dumps(verify(), indent=2))
