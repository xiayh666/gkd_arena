"""Compare the captured bench pose on an equipped checkout, without hardware access."""
import json
import unittest

from heavy_real2sim import NATIVE, ROBOT


class BenchPoseTest(unittest.TestCase):
    def setUp(self):
        from heavy_pose import POSE
        self.robot, self.native, self.pose = [json.loads(p.read_text()) for p in (ROBOT, NATIVE, POSE)]

    def test_endpoints_and_wrist_turn(self):
        from heavy_pose import project, apply_turns
        plan = project(self.robot, self.native, self.pose)
        self.assertEqual([p['turns'] for p in plan], [0,0,0,1])
        self.assertAlmostEqual(plan[1]['recovery_rad'], .023725874)
        self.assertAlmostEqual(plan[2]['recovery_rad'], -.015895930)
        self.assertAlmostEqual(plan[3]['recovery_rad'], .012220115)
        for point in plan:
            self.assertLess(abs(point['joint_rad']-point['command_rad']), .002381)
        apply_turns(self.robot,self.native,plan)
        again = project(self.robot,self.native,self.pose)
        self.assertTrue(all(p['turns']==0 for p in again))
        self.assertEqual([p['stick'] for p in plan],[p['stick'] for p in again])
