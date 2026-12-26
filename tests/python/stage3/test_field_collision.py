import hashlib
import struct
import unittest

from build_field_collision import REGIONS, build, flatten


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

    def test_flatten_thin_floor_remove_collapsed_wall_and_keep_unrelated_faces(self):
        def face(a, b, c):
            # A nonzero attribute makes byte-for-byte preservation observable.
            return struct.pack("<12fH", 1, 0, 0, *a, *b, *c, 42)

        floor = face((0, 0, .01), (1, 0, .01), (0, 1, .01))
        wall = face((0, 0, 0), (1, 0, 0), (1, 0, .01))
        outside = face((4, 3, .01), (5, 3, .01), (4, 4, .01))
        source = bytes(80) + struct.pack("<I", 3) + floor + wall + outside

        result, report = build(source)

        self.assertEqual(struct.unpack_from("<I", result, 80), (2,))
        self.assertEqual(struct.unpack_from("<12fH", result, 84),
                         (0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0))
        self.assertEqual(result[134:], outside)
        self.assertEqual(report["removed_degenerate_triangles"], 1)
        self.assertEqual(report["changed_vertex_occurrences"]["center"], 4)
        self.assertEqual(sum(report["changed_vertex_occurrences"].values()), 4)
        self.assertEqual(report["source_sha256"], hashlib.sha256(source).hexdigest())
        self.assertEqual(report["collision_sha256"], hashlib.sha256(result).hexdigest())
        self.assertEqual(build(result)[0], result)
