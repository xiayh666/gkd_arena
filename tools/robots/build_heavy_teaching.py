"""Generate a local interactive LOD from the articulated Heavy source GLB."""
from pathlib import Path
import json
import struct
import sys
import numpy as np
from build_heavy_step_geometry import glb

ROOT = Path(__file__).resolve().parents[2]
sys.path.append(str(ROOT / '.local/device-cad/lib/python3.14/site-packages'))
import fast_simplification


def build():
    path = ROOT/'frontend/public/assets/robots/heavy-1.0.7.glb'
    raw = path.read_bytes()
    size = struct.unpack_from('<I', raw, 12)[0]
    model = json.loads(raw[20:20+size])
    data = memoryview(raw)[28+size:]
    output = bytearray()
    views, accessors = [], []

    def read(index, dtype, width):
        a = model['accessors'][index]
        v = model['bufferViews'][a['bufferView']]
        return np.frombuffer(data,dtype,a['count']*width,v.get('byteOffset',0)+a.get('byteOffset',0)).reshape(-1,3)

    def write(array, position):
        views.append(dict(buffer=0,byteOffset=len(output),byteLength=array.nbytes))
        output.extend(array.tobytes())
        item = dict(bufferView=len(views)-1,componentType=5126 if position else 5125,
                    count=len(array) if position else array.size,type='VEC3' if position else 'SCALAR')
        if position:
            item.update(min=array.min(0).tolist(),max=array.max(0).tolist())
        accessors.append(item)
        return len(accessors)-1

    for mesh in model['meshes']:
        prim = mesh['primitives'][0]
        vertices = read(prim['attributes']['POSITION'],'<f4',3)
        faces = read(prim['indices'],'<u4',1)
        count = max(220,min(2200,len(faces)//12))
        if len(faces)>count:
            p,f = fast_simplification.simplify(vertices.astype(float),faces.astype(np.int32),target_count=count)
            if len(f) and np.isfinite(p).all():
                vertices,faces=p,f
        prim['attributes']={'POSITION':write(vertices.astype('<f4'),True)}
        prim['indices']=write(faces.astype('<u4'),False)
    model.update(bufferViews=views,accessors=accessors,buffers=[dict(byteLength=len(output))])
    path.with_name('heavy-teaching-1.0.7.glb').write_bytes(glb(model,bytes(output)))


if __name__=='__main__':
    build()
