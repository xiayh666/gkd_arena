#!/usr/bin/env python3
"""Export already migrated, public prototype geometry to GLB without changing triangles."""
import argparse, json, struct, hashlib
from pathlib import Path
import numpy as np
p=argparse.ArgumentParser();p.add_argument('--source',type=Path,required=True);p.add_argument('--prototype',type=Path,required=True);p.add_argument('--output',type=Path,required=True);a=p.parse_args()
model=json.loads((a.source/'model.json').read_text());hardware=json.loads((a.prototype/'services/control/simulation/infantry-hardware.json').read_text())
rawtype=np.dtype([('normal','<f4',(3,)),('vertices','<f4',(3,3)),('attr','<u2')]);blob=bytearray();views=[];accessors=[];meshes=[];nodes=[];materials=[];count=0
parts={**model['parts'],**model['visual_parts']}
colors={k:[.58,.61,.65] for k in parts};colors.update({k:[.22,.24,.27] for k in parts if k.startswith('wheel_')});colors.update({k:v['color'] for k,v in model['visual_parts'].items()})
def array(data,target,kind,component):
 while len(blob)%4:blob.append(0)
 offset=len(blob);blob.extend(data.tobytes());views.append({'buffer':0,'byteOffset':offset,'byteLength':data.nbytes,'target':target})
 item={'bufferView':len(views)-1,'componentType':component,'count':len(data),'type':kind}
 if kind=='VEC3':item.update(min=data.min(axis=0).tolist(),max=data.max(axis=0).tolist())
 accessors.append(item);return len(accessors)-1
for name,spec in parts.items():
 raw=np.memmap(a.source/'meshes'/f'{name}.stl',dtype=rawtype,offset=84,mode='r');count+=len(raw)
 points,index=np.unique(raw['vertices'].reshape(-1,3),axis=0,return_inverse=True)
 positions=array(points.astype('<f4'),34962,'VEC3',5126);indices=array(index.astype('<u4'),34963,'SCALAR',5125)
 materials.append({'name':name,'pbrMetallicRoughness':{'baseColorFactor':colors[name]+[1],'metallicFactor':.15,'roughnessFactor':.65}})
 meshes.append({'name':name,'primitives':[{'attributes':{'POSITION':positions},'indices':indices,'material':len(materials)-1}]})
 nodes.append({'name':name,'mesh':len(meshes)-1,'translation':spec['origin_world_m']})
# CAD alignment from the same native model. Convert Z-up to glTF Y-up at the root.
import math
yaw=model['drive']['cad_to_forward_yaw_rad'];nodes.append({'name':'cad-alignment','rotation':[0,0,math.sin(yaw/2),math.cos(yaw/2)],'children':list(range(len(parts)))})
nodes.append({'name':'gltf-y-up','rotation':[-math.sqrt(.5),0,0,math.sqrt(.5)],'children':[len(nodes)-1]})
assert count==model['triangles']
gltf={'asset':{'version':'2.0','generator':'GKD prototype geometry export'},'scene':0,'scenes':[{'nodes':[len(nodes)-1]}],'nodes':nodes,'meshes':meshes,'materials':materials,'buffers':[{'byteLength':len(blob)}],'bufferViews':views,'accessors':accessors}
js=json.dumps(gltf,separators=(',',':')).encode();js+=b' '*((-len(js))%4);blob.extend(b'\0'*((-len(blob))%4));glb=struct.pack('<III',0x46546c67,2,12+8+len(js)+8+len(blob))+struct.pack('<II',len(js),0x4e4f534a)+js+struct.pack('<II',len(blob),0x004e4942)+blob
a.output.mkdir(parents=True,exist_ok=True);(a.output/'infantry.glb').write_bytes(glb)
visual={'url':'/assets/robots/infantry.glb','poster':'/assets/robots/infantry.webp','triangles':count,'source_sha256':model['sha256'],'up_axis':'Z','nodes':list(parts)}
definition={'instance_id':'','definition_id':'infantry','version':'1.0.2','can_buses':sorted({m['bus'] for m in hardware['motors']}),'serial_ports':['imu','referee'],'programs':[],'motors':[{'name':m['name'],'model':m['traits']['model'],'bus':m['bus'],'id':m['id'],'joint':m['binding']['joint']} for m in hardware['motors']],'imus':[{'name':'gimbal','serial_port':'imu'}],'remotes':[{'name':'terminal','serial_port':'referee'}],'visual':visual}
(a.output/'infantry.json').write_text(json.dumps(definition,indent=2)+'\n');(a.output/'provenance.json').write_text(json.dumps({'triangles':count,'source_sha256':model['sha256'],'glb_sha256':hashlib.sha256(glb).hexdigest(),'parts':len(parts),'simplified':False},indent=2)+'\n');print('Exported',count,'triangles;',len(glb),'bytes')
