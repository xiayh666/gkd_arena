"""Compare both browser meshes and the Webots model against the registered STL."""
from pathlib import Path
import json
import re
import sys

import numpy as np
from scipy.spatial.transform import Rotation
from build_heavy_stl import DTYPE, BASE, OUT, PUBLIC, SHA, local_points, shells
import fcl


def verify(path):
    parts = shells(path)
    raw = np.memmap(path, dtype=DTYPE, offset=84, mode='r')
    data = json.loads((OUT.parent/'detachable.json').read_text())
    previous = json.loads((BASE/'detachable.json').read_text())
    for key in ('anchors','axes','travel_rad','connectors'):
        assert data[key] == previous[key], key
    assert data['source_sha256'] == SHA
    groups = {i:k for k,ids in data['groups'].items() for i in ids}
    proto = (OUT/'Heavy.proto').read_text()
    assert set(parts) == set(groups) == set(map(int,re.findall(r'DEF INSTANCE_(\d+)_VISUAL',proto)))
    assert proto.count('RotationalMotor {') == 12 and proto.count('Connector {') == 4
    assert all((OUT/name).is_file() for name in re.findall(r'"([^"]+\.obj)"',proto))

    def triangles(i):
        return local_points(raw['vertices'][np.concatenate(parts[i])].reshape(-1,3),groups[i],data)

    for name in ('heavy-teaching-1.0.7','heavy-1.0.7'):
        buf = (PUBLIC/(name+'.glb')).read_bytes()
        end = 20+int.from_bytes(buf[12:16],'little')
        model = json.loads(buf[20:end])
        def read(index,dtype):
            accessor = model['accessors'][index]
            view = model['bufferViews'][accessor['bufferView']]
            return np.frombuffer(buf,dtype,view['byteLength']//4,end+8+view['byteOffset'])
        seen = set()
        for node in model['nodes']:
            if 'mesh' not in node:
                continue
            i = int(node['name'].split('_instance_')[1].split('_')[0])
            assert node['name'].startswith(groups[i]+'_instance_')
            seen.add(i)
            primitive = model['meshes'][node['mesh']]['primitives'][0]
            points = read(primitive['attributes']['POSITION'],'<f4').reshape(-1,3)
            indices = read(primitive['indices'],'<u4')
            assert np.isfinite(points).all() and indices.max()<len(points)
            if name=='heavy-1.0.7':
                assert np.array_equal(points[indices],triangles(i).astype('<f4')), i
        assert seen == set(parts)

    def mesh(ids):
        v = np.vstack([triangles(i) for i in ids])
        m = fcl.BVHModel()
        m.beginModel(len(v)//3,len(v))
        m.addSubModel(v,np.arange(len(v),dtype='i4').reshape(-1,3))
        m.endModel()
        return m

    fixed = fcl.CollisionObject(mesh([18924675]))
    wrist = mesh(data['groups']['arm_right_wrist'])
    base = np.array(data['anchors']['arm_right_base'])
    offset = data['anchors']['arm_right_wrist']-base
    for yaw in [.4,.6,.7,.821906259]:
        r = Rotation.from_euler('z',yaw)
        pose = fcl.Transform((r*Rotation.from_euler('x',-.66322514)).as_matrix(),base+r.apply(offset))
        moving = fcl.CollisionObject(wrist,pose)
        gap = fcl.distance(moving,fixed,fcl.DistanceRequest(),fcl.DistanceResult())
        assert (gap>0) == (yaw<.7)
        print('right wrist yaw',yaw,'gap mm',gap*1000)
    print('verified triangles',len(raw),'frame references',len(parts))


if __name__=='__main__':
    verify(Path(sys.argv[1]))
