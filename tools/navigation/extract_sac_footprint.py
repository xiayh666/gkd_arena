#!/usr/bin/env python3
"""Measure a neutral-pose collision envelope, never the visual mesh bounds."""
import argparse
import hashlib
import itertools
import json
import math
from pathlib import Path
import re

import numpy as np
from scipy.spatial.transform import Rotation


def measure(source):
    tokens = re.findall(r'"(?:\\.|[^"\\])*"|#[^\n]*|[^\s{},\[\]]+|[{}\[\]]', source)
    tokens = [t for t in tokens if not t.startswith('#')]
    nodes, stack = [], []
    for i, token in enumerate(tokens):
        if token == '{':
            node = {'kind': tokens[i-1], 'start': i, 'parent': stack[-1] if stack else None,
                    'bounding': i >= 2 and tokens[i-2] == 'boundingObject'}
            nodes.append(node)
            stack.append(node)
        elif token == '}':
            stack.pop()['end'] = i
    if stack:
        raise ValueError('unbalanced PROTO')

    def fields(node):
        # Only this node's scalar fields; descendant transforms must not leak in.
        depth, out = 0, []
        for token in tokens[node['start']+1:node['end']]:
            if token in ('{', '['):
                depth += 1
            elif token in ('}', ']'):
                depth -= 1
            elif depth == 0:
                out.append(token)
        return out

    def vector(items, key, n, default):
        if key not in items:
            return np.asarray(default, dtype=float)
        i = items.index(key)+1
        if items[i] == 'IS':
            return np.asarray(default, dtype=float)
        return np.asarray(items[i:i+n], dtype=float)

    def transform(node):
        chain = []
        while node:
            chain.append(node)
            node = node['parent']
        matrix = np.eye(4)
        for node in reversed(chain):
            if node['kind'] not in ('Pose', 'Transform', 'Solid'):
                continue
            items = fields(node)
            axis = vector(items, 'rotation', 4, [0, 0, 1, 0])
            local = np.eye(4)
            if axis[3]:
                local[:3, :3] = Rotation.from_rotvec(axis[:3]/np.linalg.norm(axis[:3])*axis[3]).as_matrix()
            local[:3, :3] @= np.diag(vector(items, 'scale', 3, [1, 1, 1]))
            local[:3, 3] = vector(items, 'translation', 3, [0, 0, 0])
            matrix = matrix @ local
        return matrix

    points, kinds = [], {}
    for node in nodes:
        ancestor = node
        while ancestor and not ancestor['bounding']:
            ancestor = ancestor['parent']
        if ancestor is None:
            continue
        kind = node['kind']
        items = fields(node)
        if kind == 'Coordinate':
            raw = tokens[node['start']+1:node['end']]
            start = raw.index('point')+2
            end = raw.index(']', start)
            xyz = np.asarray(raw[start:end], dtype=float).reshape(-1, 3)
        elif kind == 'Box':
            size = vector(items, 'size', 3, [2, 2, 2])
            xyz = np.asarray(list(itertools.product([-1, 1], repeat=3)))*size/2
        elif kind == 'Cylinder':
            radius = vector(items, 'radius', 1, [1])[0]
            height = vector(items, 'height', 1, [2])[0]
            angles = np.arange(4096)*2*math.pi/4096
            # Webots R2025a cylinder axis is local Z.
            xyz = np.vstack([np.column_stack((radius*np.cos(angles), radius*np.sin(angles), np.full(len(angles), z)))
                             for z in [-height/2, height/2]])
        elif kind in ('Mesh', 'Sphere', 'Capsule', 'Cone', 'ElevationGrid', 'Plane'):
            raise ValueError(f'unsupported collision geometry: {kind}')
        else:
            continue
        matrix = transform(node)
        points.append(xyz @ matrix[:3, :3].T + matrix[:3, 3])
        kinds[kind] = kinds.get(kind, 0)+1
    if not points:
        raise ValueError('no supported collision geometry')
    points = np.concatenate(points)
    radius = float(np.linalg.norm(points[:, :2], axis=1).max())
    # Enclose finite cylinder sampling and serialize to the next millimetre.
    sampling_bound = .0002 if kinds.get('Cylinder') else 0.
    return {'schema_version': 1, 'prototype_sha256': hashlib.sha256(source.encode()).hexdigest(),
            'pose': 'PROTO neutral articulation, robot translation/rotation removed',
            'collision_geometry_counts': kinds, 'collision_bounds_m': [points.min(axis=0).tolist(), points.max(axis=0).tolist()],
            'measured_radius_m': radius, 'sampling_bound_m': sampling_bound,
            'radius_m': math.ceil((radius+sampling_bound)*1000)/1000,
            'extra_clearance_m': 0., 'limitation': 'Neutral-pose circular envelope; not an articulation-swept footprint.'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('prototype', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    result = measure(args.prototype.read_text())
    result['prototype'] = str(args.prototype.resolve())
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2)+'\n')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
