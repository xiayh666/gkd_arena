#!/usr/bin/env python3
"""Render STEP intake point previews; never alters deployment or geometry."""
import argparse
import json
from pathlib import Path
import struct
import numpy as np
from PIL import Image, ImageDraw


def main(directory):
    report = json.loads((directory / 'report.json').read_text())
    data = (directory / 'assembly.glb').read_bytes()
    length = struct.unpack_from('<I', data, 12)[0]
    gltf = json.loads(data[20:20 + length])
    blob = memoryview(data)[28 + length:]
    def points(mesh):
        a = gltf['accessors'][gltf['meshes'][mesh]['primitives'][0]['attributes']['POSITION']]
        v = gltf['bufferViews'][a['bufferView']]
        return np.frombuffer(blob, '<f4', a['count'] * 3, v.get('byteOffset', 0)).reshape(-1, 3)
    all_points, group = [], []
    for instance in report['instances']:
        p = points(instance['mesh'])[::3]
        matrix = np.array(instance['matrix']).reshape(4, 4).T
        world = p @ matrix[:3, :3].T + matrix[:3, 3]
        all_points.append(world)
        group.extend([not instance.get('base_installed', True)] * len(world))
    p = np.concatenate(all_points)
    group = np.array(group)
    # CAD Y up. Forward is -Z; this preview uses a fixed isometric camera.
    right = np.array([.8, 0, .6]); up = np.array([-.3, .8660254, .4])
    depth = np.cross(right, up)
    xy = np.stack([p @ right, p @ up], axis=1)
    low, high = xy.min(0), xy.max(0)
    xy = (xy - (low + high) / 2) * (740 / max(high - low)) + [450, 440]
    xy[:, 1] = 880 - xy[:, 1]
    order = np.argsort(p @ depth)
    for variant in ['full', 'base']:
        canvas = np.full((900, 900, 3), 245, dtype=np.uint8)
        selected = order if variant == 'full' else order[~group[order]]
        coords = xy[selected].astype(int)
        colors = np.tile([35, 40, 47], (len(coords), 1))
        if variant == 'full':
            colors[group[selected]] = [182, 76, 40]
        canvas[coords[:, 1], coords[:, 0]] = colors
        im = Image.fromarray(canvas)
        ImageDraw.Draw(im).text((20, 20), 'NEW HEAVY - ' + variant.upper() + ' / optional parts in orange', fill=(20, 20, 20))
        im.save(directory / (variant + '-preview.png'))
    print('Rendered full/base previews')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    main(parser.parse_args().directory)
