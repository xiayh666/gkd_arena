"""Exercise draft creation without any catalog or robot definition."""
import json
from pathlib import Path
import tempfile
import unittest
from import_proto import import_proto


class ImportTest(unittest.TestCase):
    def test_nested_links_and_empty_drive_inventory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            proto = root / 'Rig.proto'
            proto.write_text('''PROTO Rig [] { Robot { children [
              HingeJoint { jointParameters HingeJointParameters {}
                device [RotationalMotor {name "lift"} PositionSensor {name "lift_sensor"}]
                endPoint Solid { children [
                  DEF ARM Shape {geometry Box {}}
                  DEF Idler HingeJoint { jointParameters HingeJointParameters {}
                    endPoint Solid {children [ DEF ROLLER Shape {geometry Box {}} ]} }
                ]} }
            ]} }''')
            destination = root / 'config' / 'anonymous.json'
            import_proto(proto, destination, 'anonymous', '1.0.0', root)
            draft = json.loads(destination.read_text())
            self.assertEqual(draft['hardware']['devices']['motors'], [])
            self.assertNotIn('joints', draft['hardware']['devices'])
            self.assertEqual(draft['model']['prototype'], '../Rig.proto')
            visual = json.loads(proto.with_suffix('.editor.json').read_text())['visual']
            self.assertEqual(visual['joint_meshes'], {'lift':['ARM'], 'Idler':['ROLLER']})
            self.assertTrue(visual['url'].startswith('/assets/robots/rig-webots-'))
            self.assertEqual(visual['poster'], '')
            with self.assertRaises(FileExistsError):
                import_proto(proto, destination, 'anonymous', '1.0.0', root)
