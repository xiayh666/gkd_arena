#!/usr/bin/env python3
"""Build a separate Webots display LOD; keep full STL/GLB and all physics unchanged.
Requires fast-simplification, NumPy. Manifest records original/reduced counts and bounds.
"""
import json,re,sys
from pathlib import Path
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
ROOT=Path(__file__).resolve().parents[2]
# Use the optional CAD venv's simplifier without requiring it for ordinary Arena tools.
sys.path.append(str(ROOT/'.local/device-cad/lib/python3.14/site-packages'))
import fast_simplification
from optimize_heavy_meshes import fingerprint,DTYPE

def build(directory=None):
 directory=Path(directory) if directory is not None else ROOT/'assets/robots/assembly27/model';proto=directory/'Heavy.proto';text=proto.read_text();manifest=json.loads(proto.with_suffix('.editor.json').read_text());metadata=json.loads((directory.parent/'model.json').read_text());hashes={};report={'kind':'webots-display-lod','full_resolution_glb_unchanged':True,'physics_unchanged':True,'original_triangles':0,'display_triangles':0,'parts':{}}
 # Strip graphical subtrees before/after to prove every joint, mass and collision is unchanged.
 def strip_visuals(s):
  for name in metadata['parts']:
   m=re.search(r'DEF '+name.upper()+r'_VISUAL (?:Shape|Group)\s*\{',s);depth=1;end=m.end()
   while depth:
    depth+=(s[end]=='{')-(s[end]=='}');end+=1
   s=s[:m.start()]+'VISUAL_'+name+s[end:]
  return s
 physics=strip_visuals(text)
 for name in metadata['parts']:
  raw=np.memmap(directory/(name+'.stl'),dtype=DTYPE,offset=84,mode='r');points,indices=np.unique(raw['vertices'].reshape(-1,3),axis=0,return_inverse=True);faces=indices.reshape(-1,3).astype(np.int32)
  # Reduce each connected CAD piece independently: do not collapse one tiny
  # screw or an entire small component merely to meet a global face budget.
  edges=np.concatenate([faces[:,[0,1]],faces[:,[1,2]]])
  graph=coo_matrix((np.ones(len(edges),dtype=np.uint8),(edges[:,0],edges[:,1])),shape=(len(points),len(points))).tocsr()
  count,labels=connected_components(graph,directed=False);face_labels=labels[faces[:,0]]
  pieces=[];piece_faces=[];offset=0
  for component in range(count):
   original=faces[face_labels==component];used,ix=np.unique(original,return_inverse=True);v=points[used];f=ix.reshape(-1,3).astype(np.int32)
   rv,rf=v,f
   if len(f)>100:
    for reduction in [.9,.75,.5]:
     candidate,cf=fast_simplification.simplify(v,f,target_reduction=reduction,agg=5.)
     error=float(np.max(np.abs(np.stack([candidate.min(0),candidate.max(0)])-np.stack([v.min(0),v.max(0)]))))
     if error<=.0002:rv,rf=candidate,cf;break
   pieces.append(rv);piece_faces.append(rf+offset);offset+=len(rv)
  verts=np.concatenate(pieces);reduced=np.concatenate(piece_faces)
  assert np.isfinite(verts).all() and reduced.min()>=0 and reduced.max()<len(verts)
  bound_error=float(np.max(np.abs(np.stack([verts.min(0),verts.max(0)])-np.stack([points.min(0),points.max(0)]))))
  if bound_error>.001:raise ValueError(f'{name}: bounds changed by {bound_error} m')
  chunks=[]
  for start in range(0,len(reduced),20000):
   selected=reduced[start:start+20000];used,ix=np.unique(selected,return_inverse=True);chunk=verts[used];ix=ix.reshape(-1,3)+1;file=f'{name}-display-{len(chunks)}.obj'
   with (directory/file).open('w')as f:
    f.write('# Webots display LOD; full resolution source and physics retained separately\n');np.savetxt(f,chunk,fmt='v %.9g %.9g %.9g');np.savetxt(f,ix,fmt='f %d %d %d')
   hashes[file]=fingerprint((directory/file).read_bytes());chunks.append(file)
  shapes=' '.join(f'Shape {{ castShadows FALSE appearance PBRAppearance {{ baseColor 0.0901960784 0.0980392157 0.1137254902 roughness 0.42 metalness 0.35 }} geometry Mesh {{ url [ "{file}" ] }} }}'for file in chunks)
  replacement=f'DEF {name.upper()}_VISUAL Group {{ children [ {shapes} ] }}';m=re.search(r'DEF '+name.upper()+r'_VISUAL (?:Shape|Group)\s*\{',text);depth=1;end=m.end()
  while depth:
   depth+=(text[end]=='{')-(text[end]=='}');end+=1
  text=text[:m.start()]+replacement+text[end:];report['original_triangles']+=len(raw);report['display_triangles']+=len(reduced);report['parts'][name]={'original':len(raw),'display':len(reduced),'bounds_max_error_m':bound_error};print(name,len(raw),'->',len(reduced),flush=True)
 assert physics==strip_visuals(text)
 proto.write_text(text);manifest['mesh_fingerprints']=hashes;manifest['prototype_fingerprint']=fingerprint(text.encode());manifest['model_revision']=manifest['prototype_fingerprint'];manifest['visual']['model_revision']=manifest['model_revision'];proto.with_suffix('.editor.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n');(directory.parent/'webots-display.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report),flush=True)
if __name__=='__main__':build()
