import json
import unittest
from heavy_real2sim import NATIVE, RECORD, ROBOT, direction, fit, sync, positive_key_direction


class DirectionTest(unittest.TestCase):
    def setUp(self):
        self.robot, self.native, self.record = [json.loads(p.read_text()) for p in (ROBOT, NATIVE, RECORD)]
        self.record.update(calibration={}, directions={})
        self.row = dict(id=3, start_rad=-3.13, end_rad=-3.09, target_start=-3.13,
                        target_end=-3.09, min_cmd=0., max_cmd=.05, view='+X', rotation='cw')

    def test_observed_d_rotation(self):
        observations = self.record['positive_key_observations']
        self.assertEqual([positive_key_direction(i, observations[str(i)]) for i in range(1,5)], [-1,1,-1,-1])
        sync(self.robot,self.native,self.record)
        arms = {a['index']:a for a in self.native['arms']}
        self.assertEqual([1 if arms[i]['encoder_scale']>0 else -1 for i in range(4)],[-1,1,-1,-1])

    def test_orientation(self):
        for i, view, expected in [(1,'+Z',-1),(2,'+X',1),(3,'+X',-1),(4,'+X',1)]:
            sample = dict(self.row, id=i, view=view)
            self.assertEqual(direction(sample), expected)
            self.assertEqual(direction(dict(sample,rotation='ccw')), -expected)
            self.assertEqual(direction(dict(sample,rotation='ccw',end_rad=-3.17,
                                            target_end=-3.17,min_cmd=-.05)), expected)

    def test_unknown_motion(self):
        for change in [dict(end_rad=-3.13),dict(end_rad=3.1),dict(view='-X'),dict(max_cmd=0.)]:
            with self.assertRaises(ValueError):
                direction(dict(self.row,**change))

    def test_fit_and_feedback(self):
        self.record['local_encoder_ranges'] = {}
        self.record['directions']['3']=[self.row]
        sync(self.robot, self.native, self.record)
        m = next(m for m in self.robot['hardware']['devices']['motors'] if m['joint']=='arm_left_elbow')
        a = next(a for a in self.native['arms'] if a['index']==2)
        self.assertEqual((m['direction'],a['encoder_scale']),(-1,-1))
        self.record['calibration']['3']=dict(joint=m['joint'],source='synthetic',
            pairs_rad=[[0.,-2.],[.5,-3.],[1.,-4.]],max_error_rad=.001)
        sync(self.robot,self.native,self.record)
        self.assertEqual((a['encoder_scale'],a['encoder_offset_rad']),(-2.,-2.))
        self.assertEqual((m['ratio'],m['direction'],m['encoder_offset_rad']),(2.,-1,-2.))
        self.row['rotation']='ccw'
        with self.assertRaises(ValueError):
            sync(self.robot,self.native,self.record)

    def test_no_one_point_fit(self):
        with self.assertRaises(ValueError):
            fit([(0.,-3.13783)])

class ArcTest(unittest.TestCase):
    def arc(self, a, b, c):
        import math
        from heavy_real2sim import encoder_arc
        row = dict(id=3, start_rad=math.radians(a), via_rad=math.radians(b), end_rad=math.radians(c))
        result = encoder_arc(row)
        self.assertEqual(result['via_rad'],row['via_rad'])
        return math.degrees(result['sweep_rad'])

    def test_two_paths(self):
        self.assertAlmostEqual(self.arc(170,179,-170),20)
        self.assertAlmostEqual(self.arc(170,0,-170),-340)
        self.assertAlmostEqual(self.arc(-170,-179,170),-20)
        self.assertAlmostEqual(self.arc(-170,0,170),340)

    def test_zero_and_half_turn(self):
        self.assertAlmostEqual(self.arc(350,0,20),30)
        self.assertAlmostEqual(self.arc(0,-90,180),-180)
        self.assertAlmostEqual(self.arc(0,90,180),180)

    def test_ambiguous(self):
        for points in [(0,90,360),(10,10,80),(10,80,80)]:
            with self.assertRaises(ValueError):
                self.arc(*points)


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

    def test_elbow_boot_turn_preserves_command(self):
        import math
        from heavy_pose import project, apply_turns
        self.pose['encoder_rad']['3'] = 3.200389
        plan = project(self.robot, self.native, self.pose)
        self.assertEqual(plan[2]['turns'],1)
        self.assertAlmostEqual(plan[2]['raw_joint_rad'],math.tau-3.200389-3.0783169298847937)
        apply_turns(self.robot,self.native,plan)
        again = project(self.robot,self.native,self.pose)
        self.assertEqual(again[2]['turns'],0)
        self.assertEqual(plan[2]['stick'],again[2]['stick'])

    def test_reject_unmatched_or_incomplete(self):
        from heavy_pose import project
        for i,reading in [('1',6.2), ('4',3.8), ('3',float('nan'))]:
            pose = {'encoder_rad':dict(self.pose['encoder_rad'], **{i:reading})}
            with self.assertRaises(ValueError):
                project(self.robot,self.native,pose)
        del self.pose['encoder_rad']['2']
        with self.assertRaises(ValueError):
            project(self.robot,self.native,self.pose)
