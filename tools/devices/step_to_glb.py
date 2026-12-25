#!/usr/bin/env python3
"""Tessellate manufacturer STEP in millimetres to glTF metres, retaining CAD face normals.
Run with cadquery-ocp and numpy in a dedicated virtual environment. No geometry stand-ins.
"""
import argparse, hashlib, json, struct
from pathlib import Path
import numpy as np
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.TDocStd import TDocStd_Document
from OCP.TCollection import TCollection_ExtendedString
from OCP.XCAFDoc import XCAFDoc_DocumentTool, XCAFDoc_ColorType
from OCP.Quantity import Quantity_Color
from OCP.IFSelect import IFSelect_RetDone
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRep import BRep_Tool
from OCP.BRepLib import BRepLib_ToolTriangulatedShape
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED, TopAbs_SHELL, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS
from OCP.TopLoc import TopLoc_Location

def convert(source, output, profile=None):
    profile=profile or {}
    source_hash=hashlib.sha256(source.read_bytes()).hexdigest()
    if profile and profile["source_sha256"]!=source_hash:raise ValueError("CAD changed; review shell mapping before conversion")
    reader=STEPCAFControl_Reader();reader.SetColorMode(True)
    if reader.ReadFile(str(source))!=IFSelect_RetDone:raise ValueError('STEP import failed')
    document=TDocStd_Document(TCollection_ExtendedString('arena-motor-cad'))
    if not reader.Transfer(document):raise ValueError('STEP transfer failed')
    shape=reader.Reader().OneShape()
    if shape.IsNull():raise ValueError('STEP has no shape')
    colors=XCAFDoc_DocumentTool.ColorTool_s(document.Main())
    # Absolute 0.08 mm deflection and 0.25 rad angular tolerance retain shaft/housing detail.
    BRepMesh_IncrementalMesh(shape,0.08,False,0.25,True)
    # Keep explicit, hash-pinned CAD shell associations; never trim geometry by a bounding box.
    shells=[];shell_exp=TopExp_Explorer(shape,TopAbs_SOLID)
    if not shell_exp.More():shell_exp=TopExp_Explorer(shape,TopAbs_SHELL)
    while shell_exp.More():shells.append(shell_exp.Current());shell_exp.Next()
    face_shells=[];omitted=set(profile.get('omit_shells',[]))
    for shell_id,shell in enumerate(shells):
        member=TopExp_Explorer(shell,TopAbs_FACE)
        while member.More():face_shells.append((member.Current(),shell_id));member.Next()
    groups={};exp=TopExp_Explorer(shape,TopAbs_FACE);faces=0;omitted_faces=0
    while exp.More():
        face=TopoDS.Face(exp.Current());loc=TopLoc_Location()
        shell_id=next((index for candidate,index in face_shells if candidate.IsSame(face)),-1)
        if shell_id in omitted:omitted_faces+=1;exp.Next();continue
        tri=BRep_Tool.Triangulation_s(face,loc)
        if tri is not None and tri.NbTriangles():
            BRepLib_ToolTriangulatedShape.ComputeNormals_s(face,tri)
            color=Quantity_Color();rgb=(0.17,0.18,0.20)
            for kind in [XCAFDoc_ColorType.XCAFDoc_ColorSurf,XCAFDoc_ColorType.XCAFDoc_ColorGen]:
                if colors.GetColor(face,kind,color):
                    rgb=tuple(round(v,5) for v in [color.Red(),color.Green(),color.Blue()]);break
            material='cad'
            if profile:
                material='silver' if shell_id in profile.get('silver_shells',[]) else 'black'
                hub=profile.get('front_hub')
                if hub and shell_id==hub['shell']:
                    points=[tri.Node(i).Transformed(loc.Transformation()) for i in range(1,tri.NbNodes()+1)]
                    radial=[sum(p.Coord(axis+1)**2 for axis in range(3) if axis!=hub['axis'])**.5 for p in points]
                    if max(radial)<=hub['radius_mm']:material='silver'
                region=profile.get('silver_region')
                if region and shell_id==region['shell']:
                    points=[tri.Node(i).Transformed(loc.Transformation()) for i in range(1,tri.NbNodes()+1)]
                    if max(p.Coord(region['axis']+1) for p in points)<=region['below_mm'] and max(sum((p.Coord(axis+1)-region['center_mm'][axis])**2 for axis in range(3) if axis!=region['axis'])**.5 for p in points)<=region['radius_mm']:material='silver'
                rgb=(0.57,0.59,0.62) if material=='silver' else (0.008,0.009,0.012)
            pos,norm,indices=groups.setdefault((shell_id,material,rgb),([],[],[]));base=len(pos);reverse=face.Orientation()==TopAbs_REVERSED
            for i in range(1,tri.NbNodes()+1):
                p=tri.Node(i).Transformed(loc.Transformation());n=tri.Normal(i).Transformed(loc.Transformation())
                pos.append([p.X()/1000,p.Y()/1000,p.Z()/1000]);sign=-1 if reverse else 1
                norm.append([sign*n.X(),sign*n.Y(),sign*n.Z()])
            for i in range(1,tri.NbTriangles()+1):
                a,b,c=tri.Triangle(i).Get();indices.append([base+a-1,base+(c if reverse else b)-1,base+(b if reverse else c)-1])
            faces+=1
        exp.Next()
    if not groups:raise ValueError('No tessellated faces')
    blob=bytearray();views=[];accessors=[];materials=[];primitives=[];bounds=[];count=0
    def array(values,dtype,kind,target):
        data=np.asarray(values,dtype=dtype);data=data.reshape(-1) if kind=='SCALAR' else data
        blob.extend(b'\0'*((-len(blob))%4));offset=len(blob);blob.extend(data.tobytes())
        views.append({'buffer':0,'byteOffset':offset,'byteLength':data.nbytes,'target':target})
        item={'bufferView':len(views)-1,'componentType':5125 if dtype=='<u4' else 5126,'count':len(data),'type':kind}
        if kind=='VEC3':item.update(min=data.min(axis=0).tolist(),max=data.max(axis=0).tolist())
        accessors.append(item);return len(accessors)-1
    for (shell_id,material,rgb),(pos,norm,indices) in groups.items():
        materials.append({'name':material,'pbrMetallicRoughness':{'baseColorFactor':[*rgb,1],'metallicFactor':0.94 if material=='silver' else 0.62,'roughnessFactor':0.24 if material=='silver' else 0.36}})
        primitives.append({'attributes':{'POSITION':array(pos,'<f4','VEC3',34962),'NORMAL':array(norm,'<f4','VEC3',34962)},'indices':array(indices,'<u4','SCALAR',34963),'material':len(materials)-1})
        count+=len(indices);bounds.extend(pos)
    # Source CAD stays intact; presentation camera performs framing and no physical dimensions are inferred.
    model={'asset':{'version':'2.0','generator':'GKD official STEP tessellator'},'scene':0,'scenes':[{'nodes':list(range(len(primitives)))}],'nodes':[{'mesh':i,'name':f'cad-shell-{shell_id}',**({'rotation':profile['rotation']} if 'rotation' in profile else {})} for i,(shell_id,_,_) in enumerate(groups)],'meshes':[{'primitives':[primitive],'name':f'cad-shell-{shell_id}'} for primitive,(shell_id,_,_) in zip(primitives,groups)],'materials':materials,'accessors':accessors,'bufferViews':views,'buffers':[{'byteLength':len(blob)}]}
    js=json.dumps(model,separators=(',',':')).encode();js+=b' '*((-len(js))%4);blob.extend(b'\0'*((-len(blob))%4))
    data=struct.pack('<III',0x46546c67,2,28+len(js)+len(blob))+struct.pack('<II',len(js),0x4e4f534a)+js+struct.pack('<II',len(blob),0x004e4942)+blob
    output.write_bytes(data);bounds=np.asarray(bounds)
    return {'source_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'glb_sha256':hashlib.sha256(data).hexdigest(),'triangles':count,'cad_faces':faces,'omitted_faces':omitted_faces,'omitted_shells':sorted(omitted),'source_shells':len(shells),'materials':len(materials),'bounds_m':[bounds.min(axis=0).tolist(),bounds.max(axis=0).tolist()]}
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('source',type=Path);p.add_argument('output',type=Path);p.add_argument('--product');a=p.parse_args()
    profile=json.loads(Path(__file__).with_name('presentation.json').read_text())[a.product] if a.product else None
    report=convert(a.source,a.output,profile);a.output.with_suffix('.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report))
