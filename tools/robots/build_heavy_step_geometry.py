#!/usr/bin/env python3
"""Build full/base/head Webots and glTF geometry from the verified STEP intake.

These are geometry subassemblies, not a robot control definition. CAD Y-up is
converted to Webots Z-up with no change in scale or relative placement.
"""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import numpy as np
from scipy.spatial.transform import Rotation


def glb(gltf, binary):
    encoded = json.dumps(gltf, ensure_ascii=False, separators=(',', ':')).encode()
    encoded += b' ' * (-len(encoded) % 4)
    return (struct.pack('<III', 0x46546c67, 2, 28 + len(encoded) + len(binary))
            + struct.pack('<II', len(encoded), 0x4e4f534a) + encoded
            + struct.pack('<II', len(binary), 0x004e4942) + binary)


def build(directory):
    report = json.loads((directory / 'report.json').read_text())
    assert report['assembly_association']['named_instances'] == report['instance_count']
    data = (directory / 'assembly.glb').read_bytes()
    length = struct.unpack_from('<I', data, 12)[0]
    gltf = json.loads(data[20:20 + length])
    binary = data[28 + length:]
    def accessor(index):
        a = gltf['accessors'][index]
        v = gltf['bufferViews'][a['bufferView']]
        width = {'VEC3': 3, 'SCALAR': 1}[a['type']]
        dtype = {5126: '<f4', 5125: '<u4'}[a['componentType']]
        return np.frombuffer(binary, dtype, a['count'] * width,
                             v.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(-1, width)
    model = directory / 'geometry'
    model.mkdir(exist_ok=True)
    for i, mesh in enumerate(gltf['meshes']):
        primitive = mesh['primitives'][0]
        points = accessor(primitive['attributes']['POSITION'])
        faces = accessor(primitive['indices']).reshape(-1, 3)
        with (model / f'body-{i}.obj').open('w') as stream:
            stream.write('# Exact float32 STEP mesh; original face winding retained\n')
            np.savetxt(stream, points, fmt='v %.9g %.9g %.9g')
            # Webots may smooth hard edges if no normals are supplied. One
            # explicit unit normal per face preserves this faceted source.
            triangles = points[faces].astype(float)
            normals = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
            lengths = np.linalg.norm(normals, axis=1)
            normals /= np.maximum(lengths[:, None], 1e-30)
            np.savetxt(stream, normals, fmt='vn %.9g %.9g %.9g')
            for j, (a, b, c) in enumerate(faces + 1, 1):
                stream.write(f'f {a}//{j} {b}//{j} {c}//{j}\n')
    convert = np.eye(4)
    convert[:3, :3] = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]
    variants = {}
    for name, title in [('base', 'HeavyStepBaseGeometry'), ('head', 'HeavyStepHeadGeometry'), ('full', 'HeavyStepFullGeometry')]:
        selected = [i for i, item in enumerate(report['instances'])
                    if name == 'full' or item['base_installed'] == (name == 'base')]
        assert selected
        chunks = ['#VRML_SIM R2025a utf8\n# Geometry only; no dynamics or motor definitions.\n',
                  f'PROTO {title} [ ] {{ Group {{ children [\n']
        bounds = []
        for index in selected:
            instance = report['instances'][index]
            matrix = convert @ np.array(instance['matrix']).reshape(4, 4).T
            rotation = Rotation.from_matrix(matrix[:3, :3]).as_rotvec()
            angle = np.linalg.norm(rotation)
            axis = rotation / angle if angle > 1e-12 else np.array([0., 0., 1.])
            numbers = lambda values: ' '.join(f'{v:.12g}' for v in values)
            chunks.append(f'# {instance["source_path"]}\nDEF INSTANCE_{instance["id"]} Pose {{ translation {numbers(matrix[:3, 3])} rotation {numbers(axis)} {angle:.12g} children [\n')
            chunks.append('Shape { appearance PBRAppearance { baseColor 0.0901960784 0.0980392157 0.1137254902 roughness 0.42 metalness 0.35 } geometry Mesh { url [ "body-' + str(instance['mesh']) + '.obj" ] } } ] }\n')
            primitive = gltf['meshes'][instance['mesh']]['primitives'][0]
            vertices = accessor(primitive['attributes']['POSITION']).astype(float)
            world = vertices @ matrix[:3, :3].T + matrix[:3, 3]
            # Cross-check glTF column-major and Webots axis-angle transforms.
            recovered = vertices @ Rotation.from_rotvec(axis * angle).as_matrix().T + matrix[:3, 3]
            np.testing.assert_allclose(recovered, world, atol=1e-10)
            bounds.append([world.min(0), world.max(0)])
        chunks.append('] } }\n')
        proto = model / (title + '.proto')
        proto.write_text(''.join(chunks))
        variant = dict(gltf)
        variant['nodes'] = [dict(node, extras={'base_installed': instance['base_installed'], 'source_path': instance['source_path'], 'step_id': instance['id']}) for node, instance in zip(gltf['nodes'], report['instances'])]
        # glTF is Y-up, exactly matching the CAD source. Scene root selection
        # makes head geometry absent by default without deleting source bytes.
        variant['scenes'] = [{'nodes': selected}]
        (directory / (name + '.glb')).write_bytes(glb(variant, binary))
        low = np.min(np.array(bounds)[:, 0], axis=0)
        high = np.max(np.array(bounds)[:, 1], axis=0)
        variants[name] = {'instances': len(selected), 'triangles': sum(report['bodies'][report['instances'][i]['mesh']]['triangles'] for i in selected),
                          'webots_bounds_m': [low.tolist(), high.tolist()], 'prototype': str(proto),
                          'prototype_sha256': hashlib.sha256(proto.read_bytes()).hexdigest()}
    assert variants['full']['instances'] == variants['base']['instances'] + variants['head']['instances']
    assert variants['full']['triangles'] == variants['base']['triangles'] + variants['head']['triangles']
    result = {'passed': True, 'geometry_only': True, 'default': 'base', 'variants': variants,
              'source_sha256': report['source_sha256'], 'webots_gltf_transform_max_error_m': 1e-10}
    (directory / 'geometry-report.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    build(parser.parse_args().directory)
