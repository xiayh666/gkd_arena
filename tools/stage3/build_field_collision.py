#!/usr/bin/env python3
"""Reviewed RMUL thin-floor cleanup; preserve the authoritative visual STL unchanged."""
import hashlib
import json
import math
from pathlib import Path
import struct

ROOT=Path(__file__).resolve().parents[2]
FIELD=ROOT/'assets/simulation/infantry/1.0.2/assets/field/dd526f5a53200a0a8cb1'
REGIONS=[('center',(-1.501,1.501,-1.501,1.501),.0111,0.),('north_west',(-6.001,-3.499,1.999,4.001),.0031,0.),('south_east',(3.499,6.001,-4.001,-1.999),.0031,0.),('west_platform',(-3.101,-1.899,.199,1.401),.2017,.2),('east_platform',(1.899,3.101,-1.401,-.199),.2017,.2)]

def flatten(vertex):
 x,y,z=vertex
 for name,(xmin,xmax,ymin,ymax),height,base in REGIONS:
  if xmin<=x<=xmax and ymin<=y<=ymax and base+1e-7<z<=height:
   return (x,y,base),name
 return vertex,None

def build(source):
 assert len(source)==84+50*struct.unpack_from('<I',source,80)[0]
 triangles=[];changed={name:0 for name,_,_,_ in REGIONS};degenerate=0
 for offset in range(84,len(source),50):
  raw=source[offset:offset+50];data=struct.unpack_from('<12f',raw);vertices=[];touched=False
  for start in (3,6,9):
   vertex,name=flatten(tuple(data[start:start+3]));vertices.append(vertex)
   if name:changed[name]+=1;touched=True
  if not touched:triangles.append(raw);continue
  a,b,c=vertices;u=[b[i]-a[i] for i in range(3)];v=[c[i]-a[i] for i in range(3)]
  normal=(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]);length=math.sqrt(sum(n*n for n in normal))
  if length<1e-12:degenerate+=1;continue
  triangles.append(struct.pack('<12fH',*(n/length for n in normal),*(n for vertex in vertices for n in vertex),0))
 result=b'Arena field collision; local thin-floor flattening'.ljust(80,b'\0')+struct.pack('<I',len(triangles))+b''.join(triangles)
 return result,{'source_sha256':hashlib.sha256(source).hexdigest(),'collision_sha256':hashlib.sha256(result).hexdigest(),'input_triangles':(len(source)-84)//50,'output_triangles':len(triangles),'removed_degenerate_triangles':degenerate,'changed_vertex_occurrences':changed,'regions':[{'name':name,'bounds_xy_m':bounds,'maximum_height_m':height,'target_z_m':base} for name,bounds,height,base in REGIONS]}

if __name__=='__main__':
 source=(FIELD/'field.stl').read_bytes();result,report=build(source)
 assert all(report['changed_vertex_occurrences'].values())
 (FIELD/'field-collision.stl').write_bytes(result)
 (FIELD/'field-collision.json').write_text(json.dumps(report,indent=2)+'\n')
 print(json.dumps(report,indent=2))
