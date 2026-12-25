import math
import unittest
from extract_sac_footprint import measure


class Tests(unittest.TestCase):
    # 累积所属刚体和碰撞体变换，忽略视觉网格及世界实例坐标。
    def test_transformed_box_ignores_visuals(self):
        result = measure('Robot { translation 100 200 300 rotation 0 0 1 .3 children [ Solid { translation 1 0 0 children [ Shape { geometry Box { size 100 100 100 } } ] boundingObject Pose { translation 0 1 0 children [ Box { size 2 2 2 } ] } } ] }')
        self.assertAlmostEqual(result['measured_radius_m'], math.sqrt(8))
        self.assertEqual(result['collision_geometry_counts'], {'Box': 1})

    # 当前Webots圆柱沿Z轴，不得按旧Y轴错误计算轮胎投影。
    def test_rotated_cylinder_and_convex_vertices(self):
        result = measure('Robot { boundingObject Group { children [ Pose { rotation 1 0 0 1.5707963267948966 children [ Cylinder { radius .2 height 1 } ] } IndexedFaceSet { coord Coordinate { point [ 1 0 0, 0 1 0, 0 0 0 ] } } ] } }')
        self.assertAlmostEqual(result['measured_radius_m'], 1.)
        self.assertEqual(result['radius_m'], 1.001)


if __name__ == '__main__':
    unittest.main()
