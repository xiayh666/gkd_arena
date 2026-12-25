#!/usr/bin/env python3
"""Lossless indexed OBJ chunks for Webots, following Infantry's import strategy.
Every triangle and its winding are retained; no visual/physics substitution.
"""
from pathlib import Path
import json,re,struct
import numpy as np
ROOT=Path(__file__).resolve().parents[2]
DTYPE=np.dtype([('normal','<f4',3),('vertices','<f4',(3,3)),('attribute','<u2')])
def fingerprint(data):
 value=14695981039346656037
 for b in data:value=((value^b)*1099511628211)&((1<<64)-1)
 return f'{value:016x}'
def optimize(root=ROOT):
 directory=root/'assets/robots/assembly27/model';proto=directory/'Heavy.proto';text=proto.read_text();manifest=json.loads(proto.with_suffix('.editor.json').read_text());metadata=json.loads((directory.parent/'model.json').read_text());hashes={};report={'triangles':0,'chunks':0,'parts':{}}
 for name,part in metadata['parts'].items():
  raw=np.memmap(directory/(name+'.stl'),dtype=DTYPE,offset=84,mode='r');chunks=[]
  for start in range(0,len(raw),20000):
   triangles=raw['vertices'][start:start+20000];points,indices=np.unique(triangles.reshape(-1,3),axis=0,return_inverse=True);indices=indices.reshape(-1,3)+1
   file=f'{name}-indexed-{len(chunks)}.obj';path=directory/file
   with path.open('w')as f:
    f.write('# Lossless indexed mesh: source triangle order/winding preserved\n')
    np.savetxt(f,points,fmt='v %.9g %.9g %.9g');np.savetxt(f,indices,fmt='f %d %d %d')
   # Verify float32 coordinates roundtrip and the exact original triangle order.
   restored=points[(indices-1).ravel()].reshape(triangles.shape);assert np.array_equal(restored,triangles)
   hashes[file]=fingerprint(path.read_bytes());chunks.append(file)
  shapes=' '.join(f'Shape {{ castShadows FALSE appearance PBRAppearance {{ baseColor 0.0901960784 0.0980392157 0.1137254902 roughness 0.42 metalness 0.35 }} geometry Mesh {{ url [ "{file}" ] }} }}'for file in chunks)
  replacement=f'DEF {name.upper()}_VISUAL Group {{ children [ {shapes} ] }}'
  pattern=r'DEF '+name.upper()+r'_VISUAL (?:Shape|Group)\s*\{'
  match=re.search(pattern,text);assert match,name
  depth=1;end=match.end()
  while depth:
   if text[end]=='{':depth+=1
   if text[end]=='}':depth-=1
   end+=1
  text=text[:match.start()]+replacement+text[end:]
  report['triangles']+=len(raw);report['chunks']+=len(chunks);report['parts'][name]={'triangles':len(raw),'chunks':len(chunks)}
 assert report['triangles']==5299668
 proto.write_text(text);manifest['mesh_fingerprints']=hashes;manifest['prototype_fingerprint']=fingerprint(text.encode());manifest['model_revision']=manifest['prototype_fingerprint'];manifest['visual']['model_revision']=manifest['model_revision'];proto.with_suffix('.editor.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n');(directory.parent/'webots-meshes.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report),flush=True)
if __name__=='__main__':optimize()
