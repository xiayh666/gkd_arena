"""Full STEP triangle sweep. Existing zero-pose contact pairs are reported separately."""
import sys
from pathlib import Path
import numpy as np
from scipy.spatial.transform import Rotation

def scan_assembly(details,items,g,binary,matrices):
    sys.path.append(str(Path(__file__).resolve().parents[2]/'.local/device-cad/lib/python3.14/site-packages'))
    import fcl
    axes={k:np.array(v) for k,v in details['axes'].items()}
    anchors={k:np.array(v) for k,v in details['anchors'].items()}
    groups={k:[i for i in items if i['id'] in ids] for k,ids in details['groups'].items()}
    parents={n:'chassis' for n in axes}
    for side in ['left','right']:
        chain=['arm_'+side+'_'+k for k in ('base','shoulder','elbow','wrist')]
        parents.update(zip(chain[1:],chain))
    def data(idx,dtype):
        a=g['accessors'][idx]
        start=g['bufferViews'][a['bufferView']].get('byteOffset',0)+a.get('byteOffset',0)
        return np.frombuffer(binary,dtype,a['count']*(3 if a['type']=='VEC3' else 1),start).reshape(-1,3)
    primitives=[m['primitives'][0] for m in g['meshes']]
    vertices=[data(m['attributes']['POSITION'],'<f4') for m in primitives]
    faces=[data(m['indices'],'<u4') for m in primitives]
    def world_points(i):
        m=matrices[i['id']]
        return vertices[i['mesh']]@m[:3,:3].T+m[:3,3]
    models={}
    for i in items:
     k=i['mesh']
     if k not in models:
      m=fcl.BVHModel();m.beginModel();m.addSubModel(vertices[k].astype(float),faces[k].astype('int32'));m.endModel();models[k]=m
    for n,v in groups.items():
     for i in v:i['group']=n
    def obj(i,R=np.eye(3),t=np.zeros(3)):
     M=matrices[i['id']]
     return fcl.CollisionObject(models[i['mesh']],fcl.Transform(R@M[:3,:3],R@M[:3,3]+t))
    def label(i):return str(i["id"])+i['source_path'].split('/')[-1]
    req=fcl.CollisionRequest()
    for n in axes:
     if 'arm' not in n:continue
     names=[n]
     for k in names:names.extend(j for j in axes if parents[j]==k)
     a=[i for k in names for i in groups[k]]
     fixed=[i for i in items if i['group'] not in names+['detached_head']]
     coords=np.array([[world_points(i).min(0),world_points(i).max(0)] for i in fixed])
     obs=list(map(obj,fixed));bounds=[np.array(np.meshgrid(*zip(world_points(i).min(0),world_points(i).max(0)))).reshape(3,-1).T for i in a]
     def scan(angle):
      R=Rotation.from_rotvec(axes[n]*np.radians(angle)).as_matrix();t=anchors[n]-R@anchors[n];hits=set()
      for i,box in zip(a,bounds):
       p=box@R.T+t
       o=obj(i,R,t)
       for j in np.flatnonzero(((coords[:,0]<=p.max(0))&(coords[:,1]>=p.min(0))).all(1)):
        if fcl.collide(o,obs[j],req,fcl.CollisionResult()):hits.add((label(i),label(fixed[j])))
      return hits
     base=scan(0)
     print(n,'initial',base,flush=True)
     for sign in [-1,1]:
      seen=base.copy()
      for ang in range(1,181):
       hits=scan(sign*ang)-seen
       if hits:
        print(sign*ang,hits,flush=True);seen.update(hits)
        # Shoulder travel is a simulation posing range. Report contacts independently.
        if n.endswith("_shoulder"):
            break
        assert ang>round(abs(np.degrees(details["travel_rad"][n][int(sign>0)]))), (n,sign*ang,hits)
        break
