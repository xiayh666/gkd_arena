#!/usr/bin/env python3
"""Generate a content-addressed editor GLB from the exact installed Webots PROTO."""
from pathlib import Path
import hashlib
import json
import math
import struct
import re
import numpy as np
from webots_model import Parser, Node, vector, linked_visuals

ROOT = Path(__file__).resolve().parents[2]
PROTO = ROOT/'assets/robots/infantry/model/Infantry.proto'
OUTPUT = ROOT/'frontend/public/assets/robots'

def fingerprint(data):
    value=14695981039346656037
    for byte in data:
        value=((value^byte)*1099511628211)&((1<<64)-1)
    return f'{value:016x}'

def export(proto=PROTO, output=OUTPUT, *, mesh_loader=None):
    if mesh_loader is None:
        import trimesh
    text=proto.read_text()
    declaration=re.search(r'\bPROTO\s+(\w+)\s*\[',text)
    if not declaration or declaration.group(1)!=proto.stem:
        raise ValueError('Webots PROTO name must match its filename')
    robot=Parser(text).robot()
    blob=bytearray(); views=[]; accessors=[]; meshes=[]; nodes=[]; materials=[]
    references={}; fingerprints={}; part_nodes={}; bounds=[]; triangles=0
    edge_blob=bytearray(); edge_manifest={}
    def array(data,target,kind,component):
        while len(blob)%4:blob.append(0)
        offset=len(blob);blob.extend(data.tobytes());views.append({'buffer':0,'byteOffset':offset,'byteLength':data.nbytes,'target':target})
        item={'bufferView':len(views)-1,'componentType':component,'count':len(data),'type':kind}
        if kind=='VEC3':item.update(min=data.min(axis=0).tolist(),max=data.max(axis=0).tolist())
        accessors.append(item);return len(accessors)-1
    def geometry(shape):
        node=shape.fields['geometry']
        if node.kind=='Mesh':
            url=node.fields['url'][0]; path=(proto.parent/url).resolve()
            references[url]=hashlib.sha256(path.read_bytes()).hexdigest()
            fingerprints[url]=fingerprint(path.read_bytes())
            if mesh_loader is not None:
                return mesh_loader(path), path.stem
            mesh=trimesh.load(path,force='mesh',process=False)
            name=re.sub(r'-indexed-\d+\.obj$','',Path(url).name)
        elif node.kind=='Cylinder':
            mesh=trimesh.creation.cylinder(radius=vector(node,'radius',[1.])[0],height=vector(node,'height',[2.])[0],sections=32)
            name=shape.name or 'cylinder'
        elif node.kind=='Box':
            mesh=trimesh.creation.box(extents=vector(node,'size',[2.,2.,2.]))
            name=shape.name or 'box'
        elif node.kind=='Sphere':
            mesh=trimesh.creation.icosphere(subdivisions=2,radius=vector(node,'radius',[1.])[0]);name=shape.name or 'sphere'
        else:raise ValueError('unsupported visual geometry '+node.kind)
        return mesh,name
    # Keep every visual's composed transform exactly as in the PROTO. The named groups
    # are stable authoring handles, not a second hand-maintained articulation model.
    joint_meshes = {}
    for shape,matrix,joint in linked_visuals(robot):
        if joint and shape.name:
            joint_meshes.setdefault(joint, []).append(shape.name)
        mesh,name=geometry(shape)
        positions=np.asarray(mesh.vertices,dtype='<f4');indices=np.asarray(mesh.faces,dtype='<u4').reshape(-1)
        triangles+=len(mesh.faces)
        normals=np.asarray(mesh.vertex_normals,dtype='<f4')
        attributes={'POSITION':array(positions,34962,'VEC3',5126),'NORMAL':array(normals,34962,'VEC3',5126)}
        index=array(indices,34963,'SCALAR',5125)
        appearance=shape.fields.get('appearance',Node('PBRAppearance'))
        color=vector(appearance,'baseColor',[1.,1.,1.]);roughness=vector(appearance,'roughness',[0.])[0];metalness=vector(appearance,'metalness',[1.])[0]
        materials.append({'name':shape.name,'pbrMetallicRoughness':{'baseColorFactor':color+[1.],'roughnessFactor':roughness,'metallicFactor':metalness}})
        meshes.append({'name':shape.name,'primitives':[{'attributes':attributes,'indices':index,'material':len(materials)-1}]})
        # Crease edges are derived once, using this exact chunk's own coordinates.
        if mesh_loader is None:
            edges=mesh.face_adjacency_edges[mesh.face_adjacency_angles>np.deg2rad(30)]
            boundary=mesh.edges_unique[np.bincount(mesh.edges_unique_inverse)==1]
            edges=np.concatenate([edges,boundary])
            points=np.asarray(mesh.vertices[edges],dtype='<f4').reshape(-1,3)
            edge_manifest[shape.name]={'offset':len(edge_blob),'count':points.size}
            edge_blob.extend(points.tobytes())
        # All chunks for one part share a frame. Preserve names used by labels.
        if name not in part_nodes:
            part_nodes[name]=len(nodes);nodes.append({'name':name,'children':[]})
        item={'name':shape.name or f'visual-{len(meshes)}','mesh':len(meshes)-1,'matrix':matrix.T.reshape(-1).tolist()}
        nodes[part_nodes[name]]['children'].append(len(nodes));nodes.append(item)
        world=positions if mesh_loader is not None and np.array_equal(matrix,np.eye(4)) else positions @ matrix[:3,:3].T + matrix[:3,3];bounds.append([world.min(axis=0),world.max(axis=0)])
    nodes.append({'name':'gltf-y-up','rotation':[-math.sqrt(.5),0,0,math.sqrt(.5)],'children':list(part_nodes.values())})
    gltf={'asset':{'version':'2.0','generator':'GKD Webots PROTO visual projection'},'scene':0,'scenes':[{'nodes':[len(nodes)-1]}],'nodes':nodes,'meshes':meshes,'materials':materials,'buffers':[{'byteLength':len(blob)}],'bufferViews':views,'accessors':accessors}
    js=json.dumps(gltf,separators=(',',':')).encode();js+=b' '*((-len(js))%4);blob.extend(b'\0'*((-len(blob))%4))
    glb=struct.pack('<III',0x46546c67,2,12+8+len(js)+8+len(blob))+struct.pack('<II',len(js),0x4e4f534a)+js+struct.pack('<II',len(blob),0x004e4942)+blob
    digest=hashlib.sha256(glb).hexdigest();name=f'{proto.stem.lower()}-webots-{digest[:16]}.glb'
    output.mkdir(parents=True,exist_ok=True);(output/name).write_bytes(glb)
    bounds=np.array(bounds)
    report={'schema_version':1,'prototype_sha256':hashlib.sha256(proto.read_bytes()).hexdigest(),'mesh_sha256':references,'glb_sha256':digest,'visual':{'url':'/assets/robots/'+name,'poster':'/assets/robots/infantry.webp' if proto.resolve()==PROTO.resolve() else '','triangles':triangles,'source_sha256':hashlib.sha256(proto.read_bytes()).hexdigest(),'up_axis':'Z','nodes':list(part_nodes)},'bounds_m':[bounds[:,0].min(axis=0).tolist(),bounds[:,1].max(axis=0).tolist()],'shape_count':len(meshes)}
    report.update(prototype_fingerprint=fingerprint(proto.read_bytes()),mesh_fingerprints=fingerprints,glb_fingerprint=fingerprint(glb))
    report['model_revision']=fingerprint(json.dumps({'prototype':report['prototype_fingerprint'],'meshes':fingerprints,'glb':report['glb_fingerprint']},sort_keys=True).encode())
    report['visual']['model_revision']=report['model_revision']
    report['visual']['joint_meshes']=joint_meshes
    report['visual']['source_kind']='webots_proto'
    base=output/name.replace('.glb','-edges')
    base.with_suffix('.bin').write_bytes(edge_blob)
    base.with_suffix('.json').write_text(json.dumps(edge_manifest)+'\n')
    proto.with_suffix('.editor.json').write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps({k:v for k,v in report.items() if k!='mesh_sha256'},indent=2))
    return report
if __name__=='__main__':export()
