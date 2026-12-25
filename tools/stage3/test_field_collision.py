import hashlib
from pathlib import Path
import struct
import unittest
from build_field_collision import build,flatten,FIELD,REGIONS

class FieldCollisionTests(unittest.TestCase):
    # 五处薄层分别贴合地面或平台，不降低20cm平台本体和真正障碍。
    def test_five_regions_and_preserved_obstacles(self):
        for name,(xmin,xmax,ymin,ymax),height,base in REGIONS:
            point=((xmin+xmax)/2,(ymin+ymax)/2,height-.00001)
            mapped,region=flatten(point)
            self.assertEqual(region,name)
            self.assertEqual(mapped[2],base)
            self.assertEqual(flatten((point[0],point[1],base))[0][2],base)
            self.assertEqual(flatten((point[0],point[1],height+.01))[0][2],height+.01)
        self.assertEqual(flatten((0,3,.003)),((0,3,.003),None))

    # 源显示网格固定，所有未涉及局部修整的三角形仍按原字节出现在碰撞资源中。
    def test_deterministic_local_change_preserves_source(self):
        source=(FIELD/'field.stl').read_bytes()
        self.assertEqual(hashlib.sha256(source).hexdigest(),'3e6fe1371473eb1e5ff2d3bdfbe7cb1621d5207bc04df17982a07bf20c87ee66')
        result,report=build(source)
        self.assertEqual(result,(FIELD/'field-collision.stl').read_bytes())
        self.assertTrue(all(report['changed_vertex_occurrences'].values()))
        records={result[o:o+50] for o in range(84,len(result),50)}
        untouched=0
        for o in range(84,len(source),50):
            data=struct.unpack_from('<12f',source,o)
            if not any(flatten(tuple(data[j:j+3]))[1] for j in (3,6,9)):
                self.assertIn(source[o:o+50],records);untouched+=1
        self.assertGreater(untouched,3000)
        self.assertLess(report['output_triangles'],report['input_triangles'])
        for o in range(84,len(result),50):
            data=struct.unpack_from('<12f',result,o)
            for j in (3,6,9):
                self.assertIsNone(flatten(tuple(data[j:j+3]))[1])

if __name__=='__main__':unittest.main()
