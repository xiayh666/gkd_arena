"""Geometric regression: default axes, shared mesh instances and metre scale."""
import contextlib
import io
import json
from pathlib import Path
import struct
import tempfile
import unittest
import numpy as np
from import_heavy_faceted_step import convert


class FacetedStepTest(unittest.TestCase):
    def test_instances_keep_translation_and_shared_triangle(self):
        # A mapped triangle at 2 m must not receive mm scaling or duplicate mesh data.
        source = b'''ISO-10303-21;
HEADER;
ENDSEC;
DATA;
#20=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.));
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(1.,0.,0.));
#3=CARTESIAN_POINT('',(0.,1.,0.));
#4=POLY_LOOP('',(#1,#2,#3));
#5=FACE_OUTER_BOUND('',#4,.T.);
#6=FACE_SURFACE('',(#5),#100,.T.);
#7=CLOSED_SHELL('',(
#6));
#8=FACETED_BREP('',#7);
#9=AXIS2_PLACEMENT_3D('',#1,$,$);
#10=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#9,#8),#100);
#11=REPRESENTATION_MAP(#9,#10);
#12=CARTESIAN_POINT('',(2.,0.,0.));
#13=AXIS2_PLACEMENT_3D('',#12,$,$);
#14=MAPPED_ITEM('',#11,#13);
#15=MAPPED_ITEM('',#11,#9);
ENDSEC;
END-ISO-10303-21;
'''
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            path = directory / 'source.stp'
            path.write_bytes(source)
            with contextlib.redirect_stdout(io.StringIO()):
                convert(path, directory / 'out')
            report = json.loads((directory / 'out/report.json').read_text())
            self.assertEqual(report['unique_triangles'], 1)
            self.assertEqual(report['instanced_triangles'], 2)
            self.assertEqual(report['body_count'], 1)
            data = (directory / 'out/assembly.glb').read_bytes()
            length = struct.unpack_from('<I', data, 12)[0]
            gltf = json.loads(data[20:20 + length])
            self.assertEqual(gltf['nodes'][0]['mesh'], gltf['nodes'][1]['mesh'])
            np.testing.assert_array_equal(gltf['nodes'][0]['matrix'][12:15], [2, 0, 0])
            a = gltf['accessors'][0]
            v = gltf['bufferViews'][a['bufferView']]
            points = np.frombuffer(data, '<f4', a['count'] * 3, 28 + length + v['byteOffset']).reshape(-1, 3)
            np.testing.assert_array_equal(points.max(0), [1, 1, 0])


if __name__ == '__main__':
    unittest.main()
