"""Bound wrist clearance near the gravity-rest pose from the 1.0.7 collision triangles."""
import json
from pathlib import Path
import sys

import numpy as np
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parents[2]
sys.path.append(str(ROOT/'.local/device-cad/lib/python3.14/site-packages'))
import fcl

MODEL = ROOT/'assets/robots/assembly27/1.0.7'
anchors = json.loads((MODEL/'detachable.json').read_text())['anchors']


def geometry(name):
    lines = (MODEL/'model'/f'link-{name}-collision.obj').read_text().splitlines()
    vertices = np.array([line.split()[1:] for line in lines if line.startswith('v ')],float)
    faces = np.array([line.split()[1:] for line in lines if line.startswith('f ')],np.int32)-1
    mesh = fcl.BVHModel()
    mesh.beginModel(len(faces),len(vertices))
    mesh.addSubModel(vertices,faces)
    mesh.endModel()
    return mesh, vertices


def sweep(side):
    names = ['arm_'+side+'_'+joint for joint in ('base','shoulder','elbow','wrist')]
    base, shoulder, elbow, wrist = [np.array(anchors[n]) for n in names]
    stationary = [fcl.CollisionObject(geometry(n)[0],fcl.Transform(p))
                  for n,p in zip(names[:2],(base,shoulder))]
    mesh, pts = geometry(names[3])
    radius = float(np.linalg.norm(pts,axis=1).max())
    forearm = float(np.linalg.norm(wrist-elbow))+radius
    limit = np.deg2rad(38)
    samples = []
    # Cover the observed wrist sag after the control program is unlocked.
    for tilt in [limit, *np.arange(.662,.634,-.002)]:
        angle = 0.
        while angle < .35:
            rotation = Rotation.from_rotvec([angle-tilt,0,0]).as_matrix()
            origin = elbow+Rotation.from_rotvec([angle,0,0]).apply(wrist-elbow)
            moving = fcl.CollisionObject(mesh,fcl.Transform(rotation,origin))
            gap = min(fcl.distance(obj,moving,fcl.DistanceRequest(),fcl.DistanceResult())
                      for obj in stationary)
            if not np.isfinite(gap) or gap <= .00025:
                raise ValueError(f'Insufficient wrist clearance at {side} {angle}')
            # Bound shoulder rotation first, at this sample's folded lever length.
            upper = float(np.linalg.norm(pts @ rotation.T + origin - shoulder,axis=1).max())
            samples.append([angle,tilt,upper,gap])
            angle += .55*(gap-.00025)/forearm
    return dict(forearm=forearm,radius=radius,samples=samples)


if __name__ == '__main__':
    data = [sweep(side) for side in ('left','right')]
    (ROOT/'frontend/src/teaching/heavy-fold.json').write_text(json.dumps(data,allow_nan=False)+'\n')
