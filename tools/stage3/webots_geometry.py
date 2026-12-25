"""Webots R2025a collision serialization. Coordinates belong to the measured robot definition.

Cylinder uses local +Z, independently of the world's coordinateSystem.
Reference: https://github.com/cyberbotics/webots/blob/R2025a/docs/reference/cylinder.md
"""
import math
import numpy as np
from scipy.spatial.transform import Rotation


def cylinder_rotation(axis):
    target = np.asarray(axis, dtype=float)
    if target.shape != (3,) or not np.all(np.isfinite(target)) or np.linalg.norm(target) <= 1e-12:
        raise ValueError('cylinder axis must be a finite nonzero 3-vector')
    target = target / np.linalg.norm(target)
    cross = np.cross([0., 0., 1.], target)
    length = np.linalg.norm(cross)
    rotation = cross / length if length > 1e-12 else np.array([1., 0., 0.])
    return [*rotation.tolist(), math.acos(float(np.clip(target[2], -1., 1.)))]


def collision_node(geometry, parent):
    shapes = []
    fmt = lambda values: ' '.join(format(float(v), '.10g') for v in values)
    for hull in geometry['parts'][parent]:
        if 'points' in hull and 'faces' in hull:
            # Preserve the measured convex component instead of its enclosing box/cylinder.
            # Enclosing primitives can fill clearances needed by nested articulations.
            points = np.asarray(hull['points'], dtype=float)
            faces = np.asarray(hull['faces'])
            if (points.ndim != 2 or points.shape[1] != 3 or len(points) < 4
                    or not np.all(np.isfinite(points)) or faces.ndim != 2 or faces.shape[1] != 3
                    or not np.issubdtype(faces.dtype, np.integer) or faces.min() < 0
                    or faces.max() >= len(points)):
                raise ValueError('invalid measured collision hull')
            coordinates = ', '.join(fmt(point) for point in points)
            indices = ' '.join(' '.join(str(int(v)) for v in face) + ' -1' for face in faces)
            shapes.append(f'IndexedFaceSet {{ coord Coordinate {{ point [ {coordinates} ] }} coordIndex [ {indices} ] }}')
        elif 'cylinder' in hull:
            spec = hull['cylinder']
            rotation = cylinder_rotation(spec['axis'])
            shapes.append(f'Pose {{ translation {fmt(spec["center"])} rotation {fmt(rotation)} '
                f'children [ Cylinder {{ radius {spec["radius"]:.10g} height {spec["height"]:.10g} }} ] }}')
        else:
            spec = hull['box']
            vector = Rotation.from_matrix(np.asarray(spec['axes']).T).as_rotvec()
            angle = np.linalg.norm(vector)
            axis = vector / angle if angle > 1e-12 else np.array([0., 0., 1.])
            shapes.append(f'Pose {{ translation {fmt(spec["center"])} rotation {fmt([*axis, angle])} '
                f'children [ Box {{ size {fmt(spec["size"])} }} ] }}')
    return 'Group { children [ ' + ' '.join(shapes) + ' ] }'
