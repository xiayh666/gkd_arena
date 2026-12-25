#!/usr/bin/env python3
"""Concave CAD-part collision meshes: preserve holes, instances and rigid frames.

Adaptive QEM is accepted only after topology, extents and sampled bidirectional
point-to-surface checks. Dense non-interface housings use outer hulls. Other parts fall back to CAD.
"""
import json
from pathlib import Path
import sys
import numpy as np
from scipy.spatial import cKDTree, ConvexHull

ROOT=Path(__file__).resolve().parents[2]
sys.path.append(str(ROOT/'.local/device-cad/lib/python3.14/site-packages'))
import fast_simplification


def topology(faces):
    edges=np.concatenate([faces[:,[0,1]],faces[:,[1,2]],faces[:,[2,0]]]);edges.sort(axis=1)
    _,counts=np.unique(edges,axis=0,return_counts=True)
    return int(len(np.unique(faces))-len(counts)+len(faces)),int(np.sum(counts==1)),int(np.sum(counts>2))


def samples(points,faces):
    v=points[::max(1,len(points)//1500)]
    f=faces[::max(1,len(faces)//1500)]
    return np.concatenate([v,points[f].mean(axis=1)])


def surface_distance(points,triangles):
    # Nearest-centroid candidates followed by exact point/triangle distances;
    # this is conservative when a distant large triangle is not a candidate.
    tree=cKDTree(triangles.mean(axis=1))
    _,indices=tree.query(points,k=min(16,len(triangles)))
    indices=np.asarray(indices).reshape(len(points),-1)
    tri=triangles[indices];p=points[:,None,:]
    a,b,c=tri[:,:,0],tri[:,:,1],tri[:,:,2];ab=b-a;ac=c-a;ap=p-a
    d00=np.sum(ab*ab,axis=2);d01=np.sum(ab*ac,axis=2);d11=np.sum(ac*ac,axis=2)
    d20=np.sum(ap*ab,axis=2);d21=np.sum(ap*ac,axis=2);den=d00*d11-d01*d01
    v=np.divide(d11*d20-d01*d21,den,out=np.zeros_like(den),where=abs(den)>1e-30)
    w=np.divide(d00*d21-d01*d20,den,out=np.zeros_like(den),where=abs(den)>1e-30)
    projected=a+v[:,:,None]*ab+w[:,:,None]*ac
    distance=np.sum((p-projected)**2,axis=2)
    distance[(v<0)|(w<0)|(v+w>1)|(abs(den)<1e-30)]=np.inf
    for x,y in [(a,b),(b,c),(c,a)]:
        e=y-x;t=np.sum((p-x)*e,axis=2)/np.maximum(np.sum(e*e,axis=2),1e-30)
        q=x+np.clip(t,0,1)[:,:,None]*e
        distance=np.minimum(distance,np.sum((p-q)**2,axis=2))
    return float(np.sqrt(distance.min(axis=1)).max())


def build_meshes(directory,vertices,faces,report):
    by_mesh={}
    for item in report['instances']:by_mesh.setdefault(item['mesh'],[]).append(item['source_path'])
    details=[];hashes={}
    from optimize_heavy_meshes import fingerprint
    cache_path=directory/'collision-meshes.json'
    cache=json.loads(cache_path.read_text()) if cache_path.exists() else {}
    for i,(v,f)in enumerate(zip(vertices,faces)):
        path=directory/f'body-{i}-collision.obj'
        if cache.get('policy') in (3,4) and cache.get('source_sha256')==report['source_sha256'] and path.exists() and i<len(cache.get('meshes',[])):
            entry=cache['meshes'][i]
            new_housing=not any(any(w in n for w in ['末端连接','末端轴承座','电磁铁固定','锥形导向','接口连接','导向圆锥'])for n in by_mesh[i]) and any(any(w in n for w in ['电机','8009','4310','4340','3508','轴承','模块','电调','避震器','电池'])for n in by_mesh[i]) and len(f)>3000
            expected_method='housing_outer_hull' if new_housing else 'concave_surface'
            if entry.get('method')==expected_method and entry['mesh']==i and entry['sha256']==__import__('hashlib').sha256(path.read_bytes()).hexdigest():
                details.append(entry);hashes[path.name]=fingerprint(path.read_bytes());continue
        v=v.astype(float);f=f.astype(np.int32)
        # Rejoin sub-micron facet seams introduced by STEP/float32 conversion.
        # Preserve source samples for the actual geometric deviation check.
        raw_v,raw_f=v,f
        _,selected,inverse=np.unique(np.round(v/1e-6).astype(np.int64),axis=0,return_index=True,return_inverse=True)
        v=v[selected];f=inverse[f].astype(np.int32)
        area=np.linalg.norm(np.cross(v[f[:,1]]-v[f[:,0]],v[f[:,2]]-v[f[:,0]]),axis=1)
        f=f[area>1e-18]
        assert len(f)>0

        critical=any(any(word in name for word in ['末端连接','末端轴承座','电磁铁固定','锥形导向','接口连接','导向圆锥'])for name in by_mesh[i])
        tolerance=.00025 if critical else .00075
        original_topology=topology(f);original_bounds=np.stack([v.min(0),v.max(0)])
        original_tri=v[f];original_samples=samples(raw_v,raw_f)
        chosen_v,chosen_f=v,f;error=0.;bounds_error=0.
        housing=not critical and any(any(word in name for word in ['电机','8009','4310','4340','3508','轴承','模块','电调','避震器','电池']) for name in by_mesh[i]) and len(f)>3000
        if housing:
            hull=ConvexHull(v)
            cf=hull.simplices.copy()
            cross=np.cross(v[cf[:,1]]-v[cf[:,0]],v[cf[:,2]]-v[cf[:,0]])
            flip=np.sum(cross*hull.equations[:,:3],axis=1)<0
            cf[flip]=cf[flip][:,[0,2,1]]
            used,indices=np.unique(cf,return_inverse=True)
            chosen_v,chosen_f=v[used],indices.reshape(-1,3).astype(np.int32)
        for target in ([] if housing else [400,1200,4000,12000,40000]):
            if target>=len(f):break
            p,cf=fast_simplification.simplify(v,f,target_count=target,agg=5.)
            cf=cf.astype(np.int32)
            if not len(cf) or not np.isfinite(p).all():continue
            bounds_error=float(np.max(abs(np.stack([p.min(0),p.max(0)])-original_bounds)))
            if bounds_error>tolerance:continue
            if critical and original_topology[1:]==(0,0) and topology(cf)!=original_topology:continue
            error=max(surface_distance(original_samples,p[cf]),surface_distance(samples(p,cf),original_tri))
            if error<=tolerance:
                chosen_v,chosen_f=p,cf;break
        if chosen_f is f:error=0.;bounds_error=0.
        with path.open('w')as stream:
            stream.write('# Housing hull\n' if housing else '# CAD surface\n')
            np.savetxt(stream,chosen_v,fmt='v %.12g %.12g %.12g')
            np.savetxt(stream,chosen_f+1,fmt='f %d %d %d')
        entry={'mesh':i,'source_triangles':len(f),'collision_triangles':len(chosen_f),'interface_critical':critical,
               'method':'housing_outer_hull' if housing else 'concave_surface','topology':list(original_topology),'collision_topology':list(topology(chosen_f)),'sampled_surface_error_m':error,'bounds_error_m':bounds_error,
               'tolerance_m':tolerance,'sha256':__import__('hashlib').sha256(path.read_bytes()).hexdigest()}
        details.append(entry);hashes[path.name]=fingerprint(path.read_bytes())
        print(f'collision {i}: {len(f)} -> {len(chosen_f)}, error {error:.6g}m, critical={critical}',flush=True)
        cache_path.write_text(json.dumps({'policy':4,'source_sha256':report['source_sha256'],'meshes':details},indent=2)+'\n')
    cache_path.write_text(json.dumps({'policy':4,'source_sha256':report['source_sha256'],'meshes':details},indent=2)+'\n')
    return details,hashes
