#!/usr/bin/env python3
"""Read convert3d triangular FACETED_BREP STEP without a BREP kernel.

Only the explicitly supported subset is accepted; positions in SI metres,
body triangle winding and rigid MAPPED_ITEM instances are retained. Never
writes a robot definition or publishes a robot snapshot.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import struct
import xml.etree.ElementTree as ET
import numpy as np

ENTITY = re.compile(rb'#(\d+)=([A-Z0-9_]+)\((.*)\);\s*$')
REF = re.compile(rb'#(\d+)')


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')



def read_assembly(path):
    root = ET.parse(path).getroot()
    models = {e.attrib['id']: e for e in root.iter() if e.tag.endswith('}swModel')}
    config = next(e for e in root.iter() if e.tag.endswith('}swConfiguration') and e.attrib.get('swMostRecentConfiguration') == 'YES')
    leaves = []
    def walk(model, parent, name, hidden=False):
        children = [e for e in model if e.tag.endswith('}swReference')]
        if not children:
            leaves.append({'path': name, 'matrix': parent.T.reshape(-1).tolist(), 'hidden': hidden})
        for child in children:
            a = child.attrib
            if a.get('swSuppressed') == 'YES':
                continue
            local = np.array([float(v) for v in a['swTransform'].split()]).reshape(4, 4).T
            walk(models[a['swModelRef']], parent @ local, name + '/' + a['swName'] + '-' + a['swReferenceNumber'],
                 hidden or a.get('swHidden') == 'YES')
    model = models[config.attrib['swModelRef']]
    walk(model, np.eye(4), model.attrib['swName'])
    return leaves


def associate(instances, assembly_xml, base_xml):
    leaves = read_assembly(assembly_xml)
    matrices = np.array([leaf['matrix'] for leaf in leaves])
    base = read_assembly(base_xml)
    base_matrices = np.array([leaf['matrix'] for leaf in base])
    used = set()
    for instance in instances:
        errors = np.max(abs(matrices - instance['matrix']), axis=1)
        candidates = np.flatnonzero(errors < 1e-8)
        assert len(candidates), f"Unmatched STEP instance {instance['id']}"
        available = [i for i in candidates if i not in used]
        assert available, 'More instances than source references'
        selected = available[0]
        used.add(selected)
        leaf = leaves[selected]
        if len(candidates) > 1:
            # Coincident repeated geometry can be interchangeable. Preserve the
            # ambiguity explicitly; base membership must agree for all aliases.
            instance['coincident_source_aliases'] = [leaves[i]['path'] for i in candidates]
        instance['source_path'] = leaf['path']
        instance['source_hidden'] = leaf['hidden']
        base_candidates = np.flatnonzero(np.max(abs(base_matrices - instance['matrix']), axis=1) < 1e-8)
        relative = leaf['path'].split('/', 1)[1]
        instance['base_installed'] = any(base[i]['path'].split('/', 1)[1] == relative for i in base_candidates)
        for alias in instance.get('coincident_source_aliases', []):
            assert any(base[i]['path'].split('/', 1)[1] == alias.split('/', 1)[1] for i in base_candidates) == instance['base_installed'], 'Ambiguous base membership'
    return {'assembly_xml_sha256': hashlib.sha256(assembly_xml.read_bytes()).hexdigest(),
            'base_xml_sha256': hashlib.sha256(base_xml.read_bytes()).hexdigest(),
            'named_instances': len(instances), 'base_instances': sum(i['base_installed'] for i in instances)}

def convert(source, output, assembly_xml=None, base_xml=None):
    output.mkdir(parents=True, exist_ok=True)
    with source.open('rb') as stream:
        header = stream.read(4096)
    assert b'SI_UNIT($,.METRE.)' in header and b'SI_UNIT(.MILLI.,.METRE.)' not in header, 'Only metre STEP input supported'
    # Dense on-disk workspaces avoid millions of Python objects and memory spikes.
    maximum = 0
    digest = hashlib.sha256()
    with source.open('rb') as stream:
        for line in stream:
            digest.update(line)
            if line.startswith(b'#') and b'=' in line:
                maximum = max(maximum, int(line[1:line.index(b'=')]))
    vectors = np.memmap(output / 'vectors.tmp', mode='w+', dtype='<f8', shape=(maximum + 1, 3))
    links = np.memmap(output / 'links.tmp', mode='w+', dtype='<i4', shape=(maximum + 1, 3))
    placements, representations, maps, instances, bodies = {}, {}, {}, [], {}
    counts = Counter()
    binary = bytearray()
    views, accessors, meshes = [], [], []
    body_report = []
    shell = None
    quantization_error = 0.
    def append(array, kind, component, target):
        binary.extend(b'\0' * (-len(binary) % 4))
        views.append({'buffer': 0, 'byteOffset': len(binary), 'byteLength': array.nbytes, 'target': target})
        binary.extend(array.tobytes())
        item = {'bufferView': len(views) - 1, 'componentType': component, 'count': len(array), 'type': kind}
        if kind == 'VEC3':
            item.update(min=array.min(axis=0).tolist(), max=array.max(axis=0).tolist())
        accessors.append(item)
        return len(accessors) - 1
    def placement(index):
        if index in placements:
            return placements[index]
        p, z, x = links[index]
        axis = vectors[z].copy() if z else np.array([0., 0., 1.]); axis /= np.linalg.norm(axis)
        right = vectors[x].copy() if x else np.array([1., 0., 0.]); right -= axis * np.dot(axis, right); right /= np.linalg.norm(right)
        matrix = np.eye(4)
        matrix[:3, :3] = np.column_stack([right, np.cross(axis, right), axis])
        matrix[:3, 3] = vectors[p]
        np.testing.assert_allclose(matrix[:3, :3].T @ matrix[:3, :3], np.eye(3), atol=1e-10)
        assert abs(np.linalg.det(matrix[:3, :3]) - 1) < 1e-10
        placements[index] = matrix
        return matrix
    def statements(stream):
        pending = []
        for line in stream:
            if line.startswith(b'#') or pending:
                pending.append(line.strip())
                if line.rstrip().endswith(b';'):
                    yield b''.join(pending)
                    pending.clear()
        assert not pending, 'Truncated STEP statement'
    with source.open('rb') as stream:
        for line in statements(stream):
            match = ENTITY.match(line)
            if not match:
                continue
            index, kind, value = int(match[1]), match[2].decode(), match[3]
            counts[kind] += 1
            if kind in ('CARTESIAN_POINT', 'DIRECTION'):
                vectors[index] = [float(v) for v in value[value.index(b'(') + 1:value.rindex(b')')].split(b',')]
            elif kind == 'POLY_LOOP':
                refs = [int(v) for v in REF.findall(value)]
                assert len(refs) == 3, 'Only triangle loops supported'
                links[index] = refs
            elif kind == 'FACE_OUTER_BOUND':
                assert value.endswith(b'.T.'), 'Reversed bound is not supported'
                links[index, 0] = int(REF.search(value)[1])
            elif kind == 'FACE_SURFACE':
                assert value.endswith(b'.T.'), 'Reversed surface is not supported'
                refs = REF.findall(value)
                assert len(refs) == 2, 'Inner loops are not supported'
                links[index, 0] = int(refs[0])
            elif kind == 'AXIS2_PLACEMENT_3D':
                fields = value.split(b',')[1:]
                assert len(fields) == 3
                links[index] = [int(REF.search(v)[1]) if REF.search(v) else 0 for v in fields]
            elif kind == 'CLOSED_SHELL':
                faces = np.array([int(v) for v in REF.findall(value)], dtype=np.int32)
                triangles = links[links[links[faces, 0], 0]]
                positions = vectors[triangles]
                assert np.isfinite(positions).all()
                shell = (index, positions)
            elif kind == 'FACETED_BREP':
                assert shell is not None and int(REF.search(value)[1]) == shell[0]
                triangles = shell[1]
                points, ix = np.unique(triangles.astype('<f4').reshape(-1, 3), axis=0, return_inverse=True)
                np.testing.assert_array_equal(points[ix].reshape(triangles.shape), triangles.astype('<f4'))
                quantization_error = max(quantization_error, float(np.max(abs(triangles - triangles.astype('<f4')))))
                assert quantization_error < 1e-7
                position = append(points, 'VEC3', 5126, 34962)
                indices = append(ix.astype('<u4'), 'SCALAR', 5125, 34963)
                bodies[index] = len(meshes)
                meshes.append({'name': f'body_{index}', 'primitives': [{'attributes': {'POSITION': position}, 'indices': indices, 'material': 0}]})
                body_report.append({'id': index, 'mesh': len(meshes) - 1, 'triangles': len(triangles), 'bounds_m': [points.min(0).tolist(), points.max(0).tolist()]})
                shell = None
                print(f'body {len(meshes)}: {len(triangles)} triangles', flush=True)
            elif kind == 'ADVANCED_BREP_SHAPE_REPRESENTATION':
                refs = [int(v) for v in REF.findall(value)]
                body = [ref for ref in refs if ref in bodies]
                assert len(body) == 1
                representations[index] = body[0]
            elif kind == 'REPRESENTATION_MAP':
                refs = [int(v) for v in REF.findall(value)]
                maps[index] = (placement(refs[0]).copy(), representations[refs[1]])
            elif kind == 'MAPPED_ITEM':
                refs = [int(v) for v in REF.findall(value)]
                origin, body = maps[refs[0]]
                matrix = placement(refs[1]) @ np.linalg.inv(origin)
                instances.append({'id': index, 'body': body, 'mesh': bodies[body], 'matrix': matrix.T.reshape(-1).tolist()})
            elif kind in ('COLOUR_RGB', 'NEXT_ASSEMBLY_USAGE_OCCURRENCE', 'MANIFOLD_SOLID_BREP'):
                raise ValueError(f'Unexpected {kind}; use full CAD importer')
    assert len(meshes) == counts['FACETED_BREP']
    assert len(instances) == counts['MAPPED_ITEM']
    assert sum(b['triangles'] for b in body_report) == counts['FACE_SURFACE']
    association = associate(instances, assembly_xml, base_xml) if assembly_xml and base_xml else None
    nodes = [{'name': i.get('source_path', f'instance_{i["id"]}'), 'mesh': i['mesh'], 'matrix': i['matrix']} for i in instances]
    gltf = {'asset': {'version': '2.0', 'generator': 'Arena lossless faceted STEP reader'},
            'scene': 0, 'scenes': [{'nodes': list(range(len(nodes)))}], 'nodes': nodes, 'meshes': meshes,
            'materials': [{'name': 'heavy-dark-fallback', 'doubleSided': True, 'pbrMetallicRoughness':
                           {'baseColorFactor': [.0901960784, .0980392157, .1137254902, 1], 'roughnessFactor': .42, 'metallicFactor': .35}}],
            'buffers': [{'byteLength': len(binary)}], 'bufferViews': views, 'accessors': accessors}
    encoded = json.dumps(gltf, separators=(',', ':')).encode()
    encoded += b' ' * (-len(encoded) % 4)
    binary.extend(b'\0' * (-len(binary) % 4))
    result = struct.pack('<III', 0x46546c67, 2, 28 + len(encoded) + len(binary))
    result += struct.pack('<II', len(encoded), 0x4e4f534a) + encoded
    result += struct.pack('<II', len(binary), 0x004e4942) + binary
    (output / 'assembly.glb').write_bytes(result)
    if association:
        base_gltf = dict(gltf)
        base_gltf['scenes'] = [{'nodes': [j for j, i in enumerate(instances) if i['base_installed']]}]
        base_json = json.dumps(base_gltf, separators=(',', ':')).encode()
        base_json += b' ' * (-len(base_json) % 4)
        base_result = struct.pack('<III', 0x46546c67, 2, 28 + len(base_json) + len(binary))
        base_result += struct.pack('<II', len(base_json), 0x4e4f534a) + base_json
        base_result += struct.pack('<II', len(binary), 0x004e4942) + binary
        (output / 'base.glb').write_bytes(base_result)
    report = {'source': str(source.resolve()), 'source_sha256': digest.hexdigest(), 'unit': 'metre',
              'body_count': len(meshes), 'instance_count': len(instances), 'unique_triangles': counts['FACE_SURFACE'],
              'instanced_triangles': sum(body_report[i['mesh']]['triangles'] for i in instances),
              'source_colors': False, 'source_part_names': False, 'position_quantization_max_error_m': quantization_error, 'counts': dict(counts),
              'bodies': body_report, 'instances': instances, 'assembly_association': association, 'geometry_imported': True, 'robot_published': False}
    save(output / 'report.json', report)
    del vectors, links
    (output / 'vectors.tmp').unlink()
    (output / 'links.tmp').unlink()
    print(json.dumps({k: v for k, v in report.items() if k not in ('bodies', 'instances', 'counts')}, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--assembly-xml', type=Path)
    parser.add_argument('--base-xml', type=Path)
    args = parser.parse_args()
    convert(args.source, args.output, args.assembly_xml, args.base_xml)
