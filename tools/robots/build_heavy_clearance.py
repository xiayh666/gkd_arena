"""Regenerate teaching planner boxes from Heavy 1.0.7 rigid link colliders."""
import json
import re
from pathlib import Path
import numpy as np

root = Path(__file__).resolve().parents[2]
directory = root / 'assets/robots/assembly27/1.0.7'
details = json.loads((directory / 'detachable.json').read_text())
anchors = details['anchors']
model = directory / 'model'


# Each display mesh is also a component of its link collider, in link coordinates.
instances = dict(re.findall(r'DEF INSTANCE_(\d+)_VISUAL .*?url \[ "([^"]+)"', (model/'Heavy.proto').read_text()))


def parts(link):
    for instance in details['groups'][link]:
        part = (model/instances[str(instance)]).read_text()
        points = np.array([line.split()[1:] for line in part.splitlines() if line.startswith('v ')], float)
        # Cover each original triangle, including long faces crossing cell boundaries.
        if str(instance) in {'18924037','18924493','18923822','18924364','18924675','18923762','18924328'}:
            faces = np.array([line.split()[1:] for line in part.splitlines() if line.startswith('f ')],int)
            indices = faces-1
            assert indices.min()>=0 and indices.max()<len(points)
            triangles = points[indices]
            cells = np.floor(triangles.mean(axis=1)/.010).astype(int)
            for key in np.unique(cells,axis=0):
                vertices = triangles[(cells==key).all(axis=1)].reshape(-1,3)
                yield list(np.r_[vertices.min(0),vertices.max(0)])
        else:
            yield list(np.r_[points.min(0), points.max(0)])



fixed = [box for name in ('chassis','arm_left_base_drive','arm_right_base_drive') for box in parts(name)]
cylinders = re.findall(r'Cylinder \{ radius (\S+) height (\S+)', (model/'Heavy.proto').read_text())
assert len(cylinders) == 4
for name, (r, w) in zip(['wheel_fl','wheel_fr','wheel_br','wheel_bl'], cylinders):
    h = np.array([float(w)/2, float(r), float(r)])
    fixed.append(list(np.r_[anchors[name]-h, anchors[name]+h]))
arms = []
for side in ('left', 'right'):
    links = []
    parent = np.zeros(3)
    for joint in ('base','shoulder','elbow','wrist'):
        name = f'arm_{side}_{joint}'
        anchor = np.array(anchors[name])
        links.append(dict(offset=list(anchor-parent), boxes=list(parts(name))))
        parent = anchor
    arms.append(links)
data = json.dumps(dict(fixed=fixed, arms=arms), default=float)
(root/'frontend/src/teaching/heavy-clearance.json').write_text(re.sub(r'-?\d+\.\d+(?:e[+-]?\d+)?',lambda m:str(round(float(m[0]),6)),data)+'\n')
