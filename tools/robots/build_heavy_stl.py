"""Rebuild Heavy 1.0.7 from the December 22 binary STL and 1.0.6 joint frames."""
from pathlib import Path
from collections import defaultdict
import hashlib, json, re, subprocess, sys, tempfile
import numpy as np
from scipy.spatial.transform import Rotation
from build_heavy_detachable import ROOT, glb, save, fast_simplification
from optimize_heavy_meshes import DTYPE, fingerprint

HERE = Path(__file__).resolve().parent
BASE = ROOT/'assets/robots/assembly27/1.0.6'
OUT = BASE.parent/'1.0.7/model'
PUBLIC = ROOT/'frontend/public/assets/robots'
SHA = 'bc48b6d8634e1aecb6ec71bc322e6f212f599125e397e188bec47f7d1a114d35'


def shells(path):
    # Owners are frame references, not part identities. The table was built
    # by nearest STEP instance voting, with both rotated magnet stacks reassigned.
    with path.open('rb') as stream, tempfile.TemporaryDirectory() as temp:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != SHA:
            raise ValueError('Different STL requires new registration and shell assignment')
        stream.seek(0)
        exe = Path(temp)/'shells'
        subprocess.run(['g++','-std=c++17','-O3',HERE/'heavy_stl_shells.cpp','-o',exe],check=True)
        labels = np.frombuffer(subprocess.check_output([exe],stdin=stream),'<u4')
    order = np.argsort(labels,kind='stable')
    chunks = np.split(order,np.flatnonzero(np.diff(labels[order]))+1)
    owners = json.loads((HERE/'heavy-stl-owners.json').read_text())
    parts = defaultdict(list)
    for owner, chunk in zip(owners,chunks,strict=True):
        parts[owner].append(chunk)
    return parts


def local_points(points, group, data):
    p = (points.astype(float)-[297.649,-.112,329.613])[:,[0,2,1]]*[.001,-.001,.001]
    p -= data['anchors'][group]
    if group.endswith('_wrist'):
        # STL shows vertical magnets. Undo that pose before applying joint angles.
        p = Rotation.from_euler('x',np.arcsin(.020568787278750715)-np.pi/2).apply(p)
    if group == 'detached_head':
        p += data['head_offset_m']
    return p


# Infantry Webots palette. Keep a separate PBR material for every selectable mesh.
def color(instance):
    if instance in (18924062, 18924508):  # wrist drive housings
        return (165, 29, 45)
    if instance == 18924196:  # camera assembly
        return (134, 94, 60)
    return (23, 25, 29)


def build(path):
    parts = shells(path)
    raw = np.memmap(path,dtype=DTYPE,offset=84,mode='r')
    data = json.loads((BASE/'detachable.json').read_text())
    owner = {i:k for k,ids in data['groups'].items() for i in ids}
    old = (PUBLIC/'heavy-1.0.6.glb').read_bytes()
    model = json.loads(old[20:20+int.from_bytes(old[12:16],'little')])
    model.update(materials=[],meshes=[],bufferViews=[],accessors=[])
    buf = bytearray()
    def write(a,position):
        view = dict(buffer=0,byteOffset=len(buf),byteLength=a.nbytes)
        model['bufferViews'].append(view)
        buf.extend(a.tobytes())
        item = dict(bufferView=len(model['bufferViews'])-1,componentType=5126 if position else 5125,
                    count=len(a) if position else a.size,type='VEC3' if position else 'SCALAR')
        if position:
            item.update(min=a.min(0).tolist(),max=a.max(0).tolist())
        model['accessors'].append(item)
        return len(model['accessors'])-1

    OUT.mkdir(parents=True,exist_ok=True)
    hashes, lod, collisions = {}, [], defaultdict(list)
    total = 0
    indices = {}
    for index,node in enumerate(model['nodes']):
        if 'mesh' not in node:
            continue
        i = node.pop('extras')['step_id']
        indices[i] = index
        node.pop('matrix')
        if i not in parts:
            node.pop('mesh')
            continue
        group = owner[i]
        full, display = [], []
        for idx in parts[i]:
            tri = raw['vertices'][idx].reshape(-1,3)
            v,f = np.unique(tri.view('V12').ravel(),return_inverse=True)
            v = local_points(v.view('<f4').reshape(-1,3),group,data)
            f = f.reshape(-1,3).astype(np.int32)
            total += len(f)
            full.append((v,f))
            if len(f)>400:
                x,y = fast_simplification.simplify(v,f,target_count=max(300,len(f)//10))
                if len(y) and np.isfinite(x).all() and max(abs(np.r_[x.min(0)-v.min(0),x.max(0)-v.max(0)]))<.0005:
                    v,f=x,y
            display.append((v,f))
        x,y = join(full)
        mesh = len(model['meshes'])
        node['mesh'] = mesh
        model['materials'].append(dict(name=node['name'],doubleSided=True,pbrMetallicRoughness=dict(
            baseColorFactor=[c/255 for c in color(i)]+[1],metallicFactor=.35,roughnessFactor=.42)))
        model['meshes'].append(dict(primitives=[dict(attributes=dict(POSITION=write(x.astype('<f4'),True)),
                                                      indices=write(y.astype('<u4'),False),material=mesh)]))
        v,f = join(display)
        name = f'body-{mesh}-display.obj'
        hashes[name] = obj(name,v,f)
        lod.append(dict(mesh=mesh,source=len(y),display=len(f)))
        if not group.startswith('wheel'):
            collisions['chassis' if group.endswith('_drive') else group].append((v,f))
    assert total == len(raw)
    model['buffers']=[dict(byteLength=len(buf))]
    result = glb(model,bytes(buf))
    (PUBLIC/'heavy-1.0.7.glb').write_bytes(result)
    data.update(source_sha256=SHA,display_lod=lod,collision_meshes=[])
    for group,meshes in collisions.items():
        v,f = join(meshes)
        name = f'link-{group}-collision.obj'
        hashes[name] = obj(name,v,f)
        data['collision_meshes'].append(dict(group=group,collision_triangles=len(f),method='stl_shell_lod'))
    def replace(match):
        i = int(match[1])
        if i not in parts:
            return ''
        mesh = model['nodes'][indices[i]]['mesh']
        rgb = ' '.join(f'{c/255:.10g}' for c in color(i))
        return f'DEF INSTANCE_{i}_VISUAL Pose {{ children [ DEF {owner[i]}_instance_{i}_visual Shape {{ castShadows FALSE appearance PBRAppearance {{ baseColor {rgb} roughness 0.42 metalness 0.35 }} geometry Mesh {{ url [ "body-{mesh}-display.obj" ] }} }} ] }}'
    proto = re.sub(r'DEF INSTANCE_(\d+)_VISUAL Pose \{[^\n]+?\} \} \] \}',replace,(BASE/'model/Heavy.proto').read_text())
    assert set(re.findall(r'"([^"]+\.obj)"',proto))==set(hashes)
    rev = fingerprint(proto.encode())
    (OUT/'Heavy.proto').write_text(proto)
    editor = json.loads((BASE/'model/Heavy.editor.json').read_text())
    editor.update(model_revision=rev,prototype_fingerprint=rev,mesh_fingerprints=hashes,glb_fingerprint=fingerprint(result))
    editor['visual'].update(url='/assets/robots/heavy-1.0.7.glb',model_revision=rev,source_sha256=SHA,triangles=total)
    editor['visual']['color_encoding'] = 'srgb'
    editor['visual']['components'] = {
        'detached_head': {'kind':'assembly','name':'头部','properties':{'连接方式':'双臂电磁吸附'}}
    }
    for key,names in editor['component_parts'].items():
        editor['component_parts'][key]=[n for n in names if int(n.split('_instance_')[1].split('_')[0]) in parts]
    data['groups']={name:[i for i in ids if i in parts] for name,ids in data['groups'].items()}
    save(OUT/'Heavy.editor.json',editor)
    save(OUT.parent/'detachable.json',data)
    print(total,len(parts),len(hashes))


def join(meshes):
    offsets = np.cumsum([0]+[len(v) for v,f in meshes])
    return np.vstack([v for v,f in meshes]),np.vstack([f+offsets[j] for j,(v,f) in enumerate(meshes)])


def obj(name,v,f):
    with (OUT/name).open('w') as stream:
        np.savetxt(stream,v,fmt='v %.9g %.9g %.9g')
        np.savetxt(stream,f+1,fmt='f %d %d %d')
    return fingerprint((OUT/name).read_bytes())


if __name__=='__main__':
    build(Path(sys.argv[1]))
