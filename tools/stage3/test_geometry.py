"""Collision-axis regressions independent of Webots process timing."""
import unittest
import numpy as np
from scipy.spatial.transform import Rotation
from webots_geometry import cylinder_rotation, collision_node


class CollisionGeometryTests(unittest.TestCase):
    # The serialized rotation must point the actual Webots +Z cylinder along the measured axis.
    def test_cylinder_uses_local_z_in_all_orientations(self):
        for target in ([0,0,1], [0,0,-1], [1,0,0], [0,1,0], [-.235,-.972,0]):
            *axis, angle = cylinder_rotation(target)
            actual = Rotation.from_rotvec(np.array(axis) * angle).apply([0,0,1])
            expected = np.array(target) / np.linalg.norm(target)
            np.testing.assert_allclose(actual, expected, atol=1e-12)

    # Invalid axes must fail export rather than generate nonfinite or silently misaligned solids.
    def test_invalid_axes_are_rejected(self):
        for target in ([0,0,0], [float('nan'),0,1], [1,2], [float('inf'),0,1]):
            with self.assertRaises(ValueError):
                cylinder_rotation(target)

    # Cylinder dimensions/center and non-cylinder collision dimensions remain unchanged.
    def test_serialization_preserves_dimensions(self):
        cylinder = {'cylinder': {'axis': [0,0,1], 'center': [.1,.2,.3], 'radius': .04, 'height': .05}}
        box = {'box': {'axes': np.eye(3).tolist(), 'center': [.2,0,0], 'size': [.1,.2,.3]}}
        text = collision_node({'parts': {'fold': [cylinder, box]}}, 'fold')
        self.assertIn('translation 0.1 0.2 0.3 rotation 1 0 0 0', text)
        self.assertIn('Cylinder { radius 0.04 height 0.05 }', text)
        self.assertIn('Box { size 0.1 0.2 0.3 }', text)

    def test_measured_hull_preserves_clearances_instead_of_enclosing_box(self):
        hull = {'points': [[0,0,0], [1,0,0], [0,1,0], [0,0,1]],
            'faces': [[0,2,1], [0,1,3], [0,3,2], [1,2,3]],
            'box': {'axes': np.eye(3).tolist(), 'center': [.5,.5,.5], 'size': [1,1,1]}}
        text = collision_node({'parts': {'pitch': [hull]}}, 'pitch')
        self.assertIn('IndexedFaceSet', text)
        self.assertIn('0 2 1 -1', text)
        self.assertNotIn('Box {', text)
        hull['faces'][0][0] = 4
        with self.assertRaises(ValueError):
            collision_node({'parts': {'pitch': [hull]}}, 'pitch')


if __name__ == '__main__':
    unittest.main()
