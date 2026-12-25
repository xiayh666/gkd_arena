#!/usr/bin/env python3
"""Verify STL membership, GLB rest frames and belt input/output separation."""
import json
from pathlib import Path
import struct
import numpy as np
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parents[2]
DTYPE = np.dtype([('normal', '<f4', 3), ('vertices', '<f4', (3, 3)), ('attribute', '<u2')])


def verify():
    base = ROOT / 'assets/robots/assembly27/1.0.3'
    metadata = json.loads((base / 'model.json').read_text())
    parts = metadata['parts']
    source = np.memmap(metadata['source'], dtype=DTYPE, offset=84, mode='r')
    origin = np.array(metadata['origin_cad_mm'], dtype=np.float32)
    expected = ((source['vertices'].mean(axis=1) - origin) * .001)[:, [0, 2, 1]] * [1, -1, 1]
    actual = []
    total = 0
    data = (ROOT / 'frontend/public/assets/robots/heavy-1.0.5.glb').read_bytes()
    length = struct.unpack_from('<I', data, 12)[0]
    gltf = json.loads(data[20:20 + length])
    nodes = gltf['nodes']
    named = {n['name']: i for i, n in enumerate(nodes) if 'name' in n}
    parents = {child: i for i, node in enumerate(nodes) for child in node.get('children', [])}
    def position(i):
        result = np.array(nodes[i].get('translation', [0., 0., 0.]))
        # Stop before the standard glTF Y-up conversion root.
        if i in parents and nodes[parents[i]]['name'] != 'gltf-y-up':
            result = result + position(parents[i])
        return result
    for name, part in parts.items():
        raw = np.memmap(base / 'model' / (name + '.stl'), dtype=DTYPE, offset=84, mode='r')
        total += len(raw)
        actual.append(raw['vertices'].mean(axis=1).astype(float) + part['origin_world_m'])
        current_name = name.replace('_wrist', '_elbow_tip')
        if current_name == 'yaw':
            current_name = 'gimbal_mount'
        np.testing.assert_allclose(position(named[current_name + '_visual']), part['origin_world_m'], atol=1e-8)
    assert total == len(source) == 5_299_668
    actual = np.concatenate(actual)
    # Check both directions so omitted source geometry cannot hide behind repeats.
    error = max(float(cKDTree(expected).query(actual, workers=2)[0].max()),
                float(cKDTree(actual).query(expected, workers=2)[0].max()))
    assert error < 2e-7, error
    for side in ('left', 'right'):
        fixed = 'arm_' + side + '_base_drive'
        output = 'arm_' + side + '_base'
        assert parents[named[fixed]] == named['gltf-y-up']
        assert parents[named['arm_' + side + '_shoulder']] == named[output]
        assert .107 < np.linalg.norm(position(named[fixed]) - position(named[output])) < .109
    # Exact source components on the left: motor housing stays fixed; driven
    # pulley/support and shoulder stator move with base; upper arm pitches.
    assert {388, 389, 432} <= set(parts['arm_left_base_drive']['components'])
    assert {350, 358, 431, 448, 379, 472} <= set(parts['arm_left_base']['components'])
    assert 359 in parts['arm_left_shoulder']['components']
    proto = (ROOT / 'assets/robots/assembly27/1.0.5/model/Heavy.proto').read_text()
    assert proto.count('RotationalMotor {') == 11
    assert 'name "gimbal_yaw"' not in proto and 'name "arm_left_wrist"' not in proto
    return {'passed': True, 'triangles': total, 'world_center_max_error_m': error,
            'motor_output_spacing_mm': 108, 'fixed_motor_and_driven_base_separate': True,
            'motors': 11, 'belt_ratio_measured': False}


if __name__ == '__main__':
    print(json.dumps(verify(), indent=2))
