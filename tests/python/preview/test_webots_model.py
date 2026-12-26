"""PROTO projection tests: interfaces, nested frames, endpoint frames and fail-closed behavior."""
import unittest
import numpy as np
from webots_model import Parser, visuals

class ProjectionTests(unittest.TestCase):
    # MFString默认值的内层[]不得截断PROTO接口；实例位姿由scene给出。
    def test_interface_and_nested_transforms(self):
        root=Parser('''PROTO Example [field MFString args [] field SFVec3f translation 0 0 0] { Robot {
          translation IS translation children [Pose {translation 1 2 3 rotation 0 0 1 1.5707963267948966
            children [Shape {geometry Box {size 1 2 3}}]}] }}''').robot()
        _,matrix=list(visuals(root))[0]
        np.testing.assert_allclose(matrix@np.array([1,0,0,1]),[1,3,3,1],atol=1e-12)

    # 关节endPoint有自己的局部原点，不能把部件平铺后统一旋转。
    def test_joint_endpoint_retains_parent_frame(self):
        root=Parser('''PROTO Example [] {Robot {children [Pose {translation 1 0 0 children [
        HingeJoint {jointParameters HingeJointParameters {axis 0 0 1} endPoint DEF LINK Solid {
        translation 0 2 0 children [Shape {geometry Box {size 1 1 1}}]}}]}]}}''').robot()
        _,matrix=list(visuals(root))[0]
        np.testing.assert_allclose(matrix[:3,3],[1,2,0])

    # 未支持的模板和可见节点必须报错，不能偷偷用代理模型替代。
    def test_unsupported_visuals_are_rejected(self):
        with self.assertRaises(ValueError):Parser('%{ hidden logic }%')
        root=Parser('PROTO Example [] {Robot {children [UnknownModel {}]}}').robot()
        with self.assertRaises(ValueError):list(visuals(root))

if __name__=='__main__':unittest.main()
