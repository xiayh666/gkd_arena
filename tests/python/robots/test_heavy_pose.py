"""Synthetic encoder readings exercise the public robot and calibration profile."""
import json
import math
import unittest

from heavy_pose import apply_turns, project
from heavy_real2sim import NATIVE, ROBOT


class EncoderPoseTest(unittest.TestCase):
    def setUp(self):
        self.robot = json.loads(ROBOT.read_text())
        self.native = json.loads(NATIVE.read_text())
        self.pose = {"encoder_rad": {"1": -0.10, "2": -3.05, "3": -3.08, "4": 0.10}}

    def test_guards_and_wrist_wrap_keep_commands_stable(self):
        plan = project(self.robot, self.native, self.pose)
        self.assertEqual([point["turns"] for point in plan], [0, 0, 0, 1])
        # Each endpoint recovers 22 milliradians inside its calibrated range.
        self.assertEqual(plan[0]["recovery_rad"], 0)
        self.assertAlmostEqual(plan[1]["recovered_rad"], -3.029332126)
        self.assertAlmostEqual(plan[2]["recovered_rad"], -3.100316930)
        self.assertAlmostEqual(plan[3]["recovered_rad"], math.tau - 6.166554192)
        for point in plan:
            self.assertLessEqual(abs(point["joint_rad"] - point["command_rad"]), math.pi / 1320)
        apply_turns(self.robot, self.native, plan)
        again = project(self.robot, self.native, self.pose)
        self.assertEqual([point["turns"] for point in again], [0, 0, 0, 0])
        self.assertEqual([point["stick"] for point in plan], [point["stick"] for point in again])

    def test_elbow_boot_turn_preserves_command(self):
        self.pose['encoder_rad']['3'] = 3.200389
        plan = project(self.robot, self.native, self.pose)
        self.assertEqual(plan[2]['turns'],1)
        self.assertAlmostEqual(plan[2]['raw_joint_rad'],math.tau-3.200389-3.0783169298847937)
        apply_turns(self.robot,self.native,plan)
        again = project(self.robot,self.native,self.pose)
        self.assertEqual(again[2]['turns'],0)
        self.assertEqual(plan[2]['stick'],again[2]['stick'])

    def test_reject_unmatched_or_incomplete(self):
        for i,reading in [('1',6.2), ('4',3.8), ('3',float('nan'))]:
            pose = {'encoder_rad':dict(self.pose['encoder_rad'], **{i:reading})}
            with self.assertRaises(ValueError):
                project(self.robot,self.native,pose)
        del self.pose['encoder_rad']['2']
        with self.assertRaises(ValueError):
            project(self.robot,self.native,self.pose)
