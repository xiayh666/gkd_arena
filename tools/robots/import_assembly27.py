#!/usr/bin/env python3
"""Rebuild the complete assembly27 mesh, four wheel joints, two four-axis arms and turret pivots.

Source units/orientation and dynamics are development assumptions, recorded in model.json.
No simplification, private state, hardware access or database writes.
"""
import argparse, hashlib, json, math, struct
from pathlib import Path
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
DTYPE = np.dtype([('normal','<f4',(3,)),('vertices','<f4',(3,3)),('attribute','<u2')])
def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2)+'\n')
def fingerprint(data):
    value = 14695981039346656037
    for b in data:
        value = ((value ^ b)*1099511628211) & 0xffffffffffffffff
    return f'{value:016x}'
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('--output-dir',type=Path,default=ROOT/'assets/robots/assembly27/1.0.3')
    parser.add_argument('--asset-prefix',default='heavy-1.0.3')
    parser.add_argument('--definition',type=Path,help='Optional source definition to update; current deployment is not changed by default')
    args=parser.parse_args()
    sourcehash=hashlib.sha256(args.source.read_bytes()).hexdigest()
    gimbal=json.loads((Path(__file__).parent/'heavy-gimbal-parts.json').read_text())
    assert sourcehash==gimbal['source_sha256'], 'Gimbal component map requires the exact inspected STL'

    raw=np.memmap(args.source,dtype=DTYPE,offset=84,mode='r')
    with args.source.open('rb') as f:
        f.seek(80); count=struct.unpack('<I',f.read(4))[0]
    assert args.source.stat().st_size == 84+50*count and len(raw)==count
    assert np.isfinite(raw['vertices']).all()
    vertices,index=np.unique(raw['vertices'].reshape(-1,3),axis=0,return_inverse=True)
    index=index.reshape(-1,3).astype(np.int32)
    graph=coo_matrix((np.ones(2*count,dtype=np.uint8),(index[:,[0,1]].ravel(),index[:,[1,2]].ravel())),shape=(len(vertices),len(vertices))).tocsr()
    n,labels=connected_components(graph,directed=False)
    component=labels[index[:,0]]
    low=np.full((n,3),np.inf); high=-low.copy()
    np.minimum.at(low,labels,vertices);np.maximum.at(high,labels,vertices)
    centers=(low+high)/2; sizes=high-low; counts=np.bincount(component,minlength=n)
    print(f'{count} triangles, {n} connected components',flush=True)
    # Four repeated tyre envelopes; X is the axle direction, Y CAD up.
    tires=np.flatnonzero((sizes[:,0]>20)&(sizes[:,0]<50)&(sizes[:,1]>140)&(sizes[:,1]<145)&(sizes[:,2]>140)&(sizes[:,2]<145))
    assert len(tires)==5, f'Unexpected wheel shell count: {tires}' # one tyre is split in half
    anchors={
        'wheel_fl':[24.0488,78.2106,149.1920],
        'wheel_fr':[571.2492,78.2106,149.1920],
        'wheel_bl':[41.9488,76.0968,575.9914],
        'wheel_br':[553.3492,76.0968,575.9914],
    }
    yaw_anchor=gimbal['yaw_anchor_cad_mm']
    pitch_anchor=gimbal['pitch_anchor_cad_mm']
    # Repeated 57 mm (4310) and 98 mm (8009P) shells locate base, shoulder
    # and elbow. Wrist pivot and geometry boundary are inferred, not CAD mates.
    arm_chains={}
    for side,dx,dy in [('left',0.,0.),('right',340.,-3.)]:
        chain=[]
        for joint,pivot,axis,model in [
            ('base',[127.65,366.01,284.19],[0,0,1],'DM_J4310'),
            ('shoulder',[142.48,430.01,284.12],[1,0,0],'DM_J8009P'),
            ('elbow',[128.31,430.01,572.88],[1,0,0],'DM_J4310'),
            ('wrist',[132.1,520.,490.],[1,0,0],'DM_J4340')]:
            name=f'arm_{side}_{joint}'
            anchors[name]=[pivot[0]+dx,pivot[1]+dy,pivot[2]]
            chain.append(dict(name=name,axis=axis,model=model))
        arm_chains[side]=chain
    anchors['yaw']=yaw_anchor;anchors['pitch']=pitch_anchor
    for side,dx,dy in [('left',0.,0.),('right',340.,-3.)]:
        anchors[f'arm_{side}_base_drive']=[127.65+dx,367.86+dy,392.19]
    names=['chassis',*anchors]
    ids={name:i for i,name in enumerate(names)}
    group=np.zeros(n,dtype=np.int32)
    for name,anchor in list(anchors.items())[:4]:
        a=np.array(anchor)
        mask=(np.abs(centers[:,0]-a[0])<34)&(np.linalg.norm(centers[:,1:]-a[1:],axis=1)<73)&(low[:,1]>=a[1]-73)&(high[:,1]<=a[1]+73)&(low[:,2]>=a[2]-73)&(high[:,2]<=a[2]+73)
        assert np.all(group[mask]==0)
        group[mask]=ids[name]
    for side,dx,dy in [('left',0.,0.),('right',340.,-3.)]:
        mask=(centers[:,0]>80+dx)&(centers[:,0]<195+dx)&(centers[:,1]>330+dy)&(centers[:,1]<560+dy)&(group==0)
        group[mask]=ids[f'arm_{side}_shoulder']
        base=mask&(centers[:,1]<400+dy)&(np.abs(centers[:,2]-392.19)<65)
        elbow=mask&((centers[:,1]>470+dy)|((centers[:,2]>535)&(sizes[:,2]<100)))
        # Belt input motor is chassis-mounted, 108 mm behind the output axis.
        group[base]=ids[f'arm_{side}_base_drive']
        driven=mask&(np.abs(centers[:,2]-284.19)<55)&(centers[:,1]<400+dy)
        group[driven]=ids[f'arm_{side}_base']
        # Shoulder stator and the two upright support plates belong to the
        # yawing base; the long upper arm and output flange pitch separately.
        support=mask&(np.abs(centers[:,2]-284.19)<2)&(sizes[:,1]>90)&(sizes[:,2]>90)&(sizes[:,2]<105)
        group[support]=ids[f'arm_{side}_base']
        group[elbow]=ids[f'arm_{side}_elbow']
    # Component membership is inspected and pinned to the source SHA256; broad
    # bounding boxes previously mixed the fixed enclosure with yaw and omitted
    # the forward barrel/feeder from pitch.
    for name in ['yaw','pitch']:
        components=np.array(gimbal[name+'_components'])
        assert np.all(group[components]==0), 'Gimbal map overlaps a wheel or arm'
        group[components]=ids[name]
    assert np.all(group[gimbal['fixed_components']]==0)
    assert all(group[i]>0 for i in tires)
    triangle_group=group[component]
    triangle_centers=raw['vertices'].mean(axis=1)
    for side,dy in [('left',0.),('right',-3.)]:
        # The exported forearm/wrist is a connected CAD shell. Keep every
        # triangle, but split its terminal region for the inferred wrist link.
        wrist=(triangle_group==ids[f'arm_{side}_elbow'])&(triangle_centers[:,1]>495+dy)&(triangle_centers[:,2]<540)
        triangle_group[wrist]=ids[f'arm_{side}_wrist']
    # CAD Y up -> Webots Z up, right-handed: (X,-Z,Y). Base is ground.
    origin=np.array([297.649,raw['vertices'][:,:,1].min(),362.5917],dtype=np.float32)
    def transform(points):
        p=(points-origin)*.001
        return p[..., [0,2,1]]*np.array([1,-1,1],dtype=np.float32)
    modeldir=args.output_dir/'model'; modeldir.mkdir(parents=True,exist_ok=True)
    public=ROOT/'frontend/public/assets/robots'; public.mkdir(parents=True,exist_ok=True)
    blob=bytearray();views=[];accessors=[];meshes=[];nodes=[];materials=[];part_nodes=[];meshhash={};specs={};shapes={};edge_blob=bytearray();edge_manifest={}
    def array(a,target,kind,ctype):
        while len(blob)%4:blob.append(0)
        start=len(blob);blob.extend(a.tobytes());views.append({'buffer':0,'byteOffset':start,'byteLength':a.nbytes,'target':target})
        item={'bufferView':len(views)-1,'componentType':ctype,'count':len(a),'type':kind}
        if kind=='VEC3':item.update(min=a.min(0).tolist(),max=a.max(0).tolist())
        accessors.append(item);return len(accessors)-1
    for k,name in enumerate(names):
        selected=raw[triangle_group==k].copy(); anchor=transform(np.array(anchors[name],dtype=np.float32)) if k else np.zeros(3,dtype=np.float32)
        selected['vertices']=transform(selected['vertices'])-anchor
        normal=selected['normal'].copy();selected['normal']=normal[:,[0,2,1]]*np.array([1,-1,1],dtype=np.float32)
        stl=bytes(80)+struct.pack('<I',len(selected))+selected.tobytes()
        meshfile=f'{name}.stl';(modeldir/meshfile).write_bytes(stl);meshhash[meshfile]=fingerprint(stl)
        points,ix=np.unique(selected['vertices'].reshape(-1,3),axis=0,return_inverse=True)
        pos=array(points.astype('<f4'),34962,'VEC3',5126);ind=array(ix.astype('<u4'),34963,'SCALAR',5125)
        # Match the established infantry Webots material exactly across every part.
        color=[.0901960784,.0980392157,.1137254902]
        # Boundary and >30 degree crease edges, once offline rather than on UI entry.
        faces=ix.reshape(-1,3).astype(np.uint32)
        edge=np.concatenate([faces[:,[0,1]],faces[:,[1,2]],faces[:,[2,0]]])
        edge.sort(axis=1)
        keys=(edge[:,0].astype(np.uint64)<<32)|edge[:,1]
        order=np.argsort(keys); sorted_keys=keys[order]
        previous=np.r_[False,sorted_keys[1:]==sorted_keys[:-1]]
        following=np.r_[sorted_keys[:-1]==sorted_keys[1:],False]
        keep=~(previous|following)
        pair=np.flatnonzero(following & ~previous)
        normals=selected['normal'];length=np.linalg.norm(normals,axis=1);normals=normals/np.maximum(length[:,None],1e-12)
        dots=np.einsum('ij,ij->i',normals[order[pair]%len(selected)],normals[order[pair+1]%len(selected)])
        keep[pair]=dots<math.cos(math.radians(30))
        lines=points[edge[order[keep]]].astype('<f4').reshape(-1,3)
        edge_manifest[name+'_visual']={'offset':len(edge_blob),'count':int(lines.size)}
        edge_blob.extend(lines.tobytes())
        del faces,edge,keys,order,sorted_keys,previous,following,keep,pair,normals,dots,lines
        materials.append({'name':name+'_visual','pbrMetallicRoughness':{'baseColorFactor':color+[1],'metallicFactor':.35,'roughnessFactor':.42},'doubleSided':True})
        meshes.append({'name':name+'_visual','primitives':[{'attributes':{'POSITION':pos},'indices':ind,'material':k}]})
        nodes.append({'name':name+'_visual','mesh':k}); child=len(nodes)-1
        nodes.append({'name':name,'translation':anchor.tolist(),'children':[child]});part_nodes.append(len(nodes)-1)
        shapes[name]=f'DEF {name.upper()}_VISUAL Shape {{ castShadows FALSE appearance PBRAppearance {{ baseColor {" ".join(map(str,color))} roughness 0.42 metalness 0.35 }} geometry Mesh {{ url [ "{meshfile}" ] }} }}'
        specs[name]={'triangles':len(selected),'components':np.unique(component[triangle_group==k]).tolist(),'origin_world_m':anchor.tolist(),'bounds_local_m':[selected['vertices'].min(axis=(0,1)).tolist(),selected['vertices'].max(axis=(0,1)).tolist()]}
        print(name,len(selected),flush=True)
    # GLB uses the same four-link chain and rest transforms as the PROTO.
    roots=[part_nodes[0],*part_nodes[1:5],*[part_nodes[ids[f'arm_{side}_base_drive']] for side in ('left','right')]]
    for chain in arm_chains.values():
        for i,joint in enumerate(chain):
            node=part_nodes[ids[joint['name']]]
            if i:
                parent=part_nodes[ids[chain[i-1]['name']]]
                nodes[parent]['children'].append(node)
                nodes[node]['translation']=(np.array(specs[joint['name']]['origin_world_m'])-np.array(specs[chain[i-1]['name']]['origin_world_m'])).tolist()
            else: roots.append(node)
    yaw_node=part_nodes[ids['yaw']];pitch_node=part_nodes[ids['pitch']]
    nodes[pitch_node]['translation']=(np.array(specs['pitch']['origin_world_m'])-np.array(specs['yaw']['origin_world_m'])).tolist()
    nodes[yaw_node]['children'].append(pitch_node)
    roots.append(yaw_node)
    nodes.append({'name':'gltf-y-up','rotation':[-math.sqrt(.5),0,0,math.sqrt(.5)],'children':roots})
    gltf={'asset':{'version':'2.0','generator':'GKD assembly27 STL import'},'scene':0,'scenes':[{'nodes':[len(nodes)-1]}],'nodes':nodes,'meshes':meshes,'materials':materials,'buffers':[{'byteLength':len(blob)}],'bufferViews':views,'accessors':accessors}
    js=json.dumps(gltf,separators=(',',':')).encode();js+=b' '*((-len(js))%4);blob.extend(b'\0'*((-len(blob))%4))
    glb=struct.pack('<III',0x46546c67,2,28+len(js)+len(blob))+struct.pack('<II',len(js),0x4e4f534a)+js+struct.pack('<II',len(blob),0x004e4942)+blob
    (public/(args.asset_prefix+'.glb')).write_bytes(glb)
    (public/(args.asset_prefix+'-edges.bin')).write_bytes(edge_blob)
    save(public/(args.asset_prefix+'-edges.json'),edge_manifest)
    proto='''#VRML_SIM R2025a utf8
# Geometry-derived development model. Masses/actuators are assumptions, not measured hardware.
# Two four-axis arms: each 4310 base, 8009P shoulder, 4310 elbow, 4340 wrist.
# Speed-mode CAN profiles and bus IDs are simulation development settings.
PROTO Heavy [
 field SFVec3f translation 0 0 0.01
 field SFRotation rotation 0 0 1 0
 field SFString name "heavy"
 field SFString controller "<extern>"
 field MFString controllerArgs []
 field SFBool supervisor FALSE
] { Robot {
 translation IS translation
 rotation IS rotation
 name IS name
 controller IS controller
 controllerArgs IS controllerArgs
 supervisor IS supervisor
 children [
 GPS { name "chassis_gps" }
 InertialUnit { name "chassis_imu" }
 Gyro { name "chassis_gyro" }
 Accelerometer { name "chassis_accelerometer" }
'''+shapes['chassis']+'\n'+''.join(f'Pose {{ translation {" ".join(map(str,specs[f"arm_{side}_base_drive"]["origin_world_m"]))} children [ {shapes[f"arm_{side}_base_drive"]} ] }}\n' for side in ('left','right'))
    wheel_names=list(anchors)[:4]
    for name in wheel_names:
        anchor=' '.join(map(str,specs[name]['origin_world_m']))
        proto+=f'''HingeJoint {{ jointParameters HingeJointParameters {{ axis 1 0 0 anchor {anchor} dampingConstant 0.02 }}
 device [ RotationalMotor {{ sound "" name "{name}" maxVelocity 30 maxTorque 10 }} PositionSensor {{ name "{name}_sensor" }} ]
 endPoint DEF {name.upper()}_LINK Solid {{ translation {anchor} name "{name}" children [ {shapes[name]} ]
 boundingObject Pose {{ rotation 0 1 0 1.5707963267948966 children [ Cylinder {{ radius 0.0714375 height 0.0455433 }} ] }} physics Physics {{ density -1 mass 0.5 }} }} }}
'''
    def arm_joint(chain,index,parent_anchor):
        joint=chain[index];name=joint['name']
        anchor=np.array(specs[name]['origin_world_m'])
        relative=' '.join(map(str,(anchor-parent_anchor).tolist()))
        axis=' '.join(map(str,joint['axis']))
        local=np.asarray(specs[name]['bounds_local_m'])
        center=' '.join(map(str,((local[0]+local[1])/2).tolist()))
        size=' '.join(map(str,np.maximum(local[1]-local[0],.005).tolist()))
        children=shapes[name]
        if index+1<len(chain):children+=arm_joint(chain,index+1,anchor)
        return f'''HingeJoint {{ jointParameters HingeJointParameters {{ axis {axis} anchor {relative} dampingConstant 0.15 minStop -0.8 maxStop 0.8 }}
 device [ RotationalMotor {{ sound "" name "{name}" maxVelocity 2 maxTorque 12 }} PositionSensor {{ name "{name}_sensor" }} ]
 endPoint DEF {name.upper()}_LINK Solid {{ translation {relative} name "{name}" children [ {children} ]
 boundingObject Pose {{ translation {center} children [ Box {{ size {size} }} ] }} physics Physics {{ density -1 mass 0.5 }} }} }}
'''
    for chain in arm_chains.values():proto+=arm_joint(chain,0,np.zeros(3))
    yaw=' '.join(map(str,specs['yaw']['origin_world_m'])); pitch=' '.join(map(str,(np.array(specs['pitch']['origin_world_m'])-np.array(specs['yaw']['origin_world_m'])).tolist()))
    proto+=f'''HingeJoint {{ jointParameters HingeJointParameters {{ axis 0 0 1 anchor {yaw} dampingConstant 0.2 }}
 device [ RotationalMotor {{ sound "" name "gimbal_yaw" maxVelocity 2.5 maxTorque 12 }} PositionSensor {{ name "gimbal_yaw_sensor" }} ]
 endPoint DEF YAW_LINK Solid {{ translation {yaw} name "yaw" children [ {shapes['yaw']}
 HingeJoint {{ jointParameters HingeJointParameters {{ axis 1 0 0 anchor {pitch} dampingConstant 0.1 minStop -1.2 maxStop 1.2 }}
 device [ RotationalMotor {{ sound "" name "gimbal_pitch" maxVelocity 2 maxTorque 8 }} PositionSensor {{ name "gimbal_pitch_sensor" }} ]
 endPoint DEF PITCH_LINK Solid {{ translation {pitch} name "pitch" children [ {shapes['pitch']} Camera {{ name "gimbal_camera" width 640 height 480 fieldOfView 1.2 }} ] boundingObject Box {{ size 0.08 0.08 0.08 }} physics Physics {{ density -1 mass 1.2 }} }} }} ] boundingObject Box {{ size 0.40 0.30 0.30 }} physics Physics {{ density -1 mass 3.0 }} }} }}
'''
    proto+=''' ]
 boundingObject Pose { translation 0 0 0.19 children [ Box { size 0.42 0.44 0.2 } ] }
 physics Physics { density -1 mass 20 }
} }
'''
    (modeldir/'Heavy.proto').write_text(proto)
    visual={'url':'/assets/robots/'+args.asset_prefix+'.glb','poster':'/assets/robots/'+args.asset_prefix+'.webp','triangles':count,'source_sha256':sourcehash,'up_axis':'Z','nodes':names,'model_revision':fingerprint(proto.encode()),'source_kind':'webots_proto'}
    component_names={f"motor:{j['name']}_motor":f"{label}·{joint_label} {j['model'].removeprefix('DM_J')}" for side,label in [('left','左臂'),('right','右臂')] for j,joint_label in zip(arm_chains[side],['基座','肩部','肘部','腕部'])}
    save(modeldir/'Heavy.editor.json',{'component_names':component_names,'schema_version':1,'prototype_fingerprint':fingerprint(proto.encode()),'mesh_fingerprints':meshhash,'glb_fingerprint':fingerprint(glb),'model_revision':visual['model_revision'],'visual':visual})
    save(modeldir.parent/'model.json',{'source':str(args.source.resolve()),'source_sha256':sourcehash,'triangles':count,'components':n,'units_assumed':'mm','cad_up_axis':'Y','webots_up_axis':'Z','origin_cad_mm':origin.tolist(),'parts':specs,'observed_actuators_from_user_photo':{'per_arm':{'4310':2,'8009P':1,'4340':1},'arm_count':2,'total':{'4310':4,'8009P':2,'4340':2}},'assumptions':{'wheel_motor':'DJI_M3508 simulation placeholder, CAN IDs 1..4 on can0','actuator_mapping':'per arm: 4310 base, 8009P shoulder, 4310 elbow, 4340 wrist; yaw/pitch belong to the separate central gimbal; can0 chassis, can1 both arms (IDs 1..8), can2 separate gimbal; IDs are simulation assignments', 'wrist_geometry':'terminal region split by triangle centroids from connected forearm shell; pivot and segmentation are estimates, no independently identified 4340 shell','base_transmission':{'type':'timing_belt','motor_cad_mm':[127.65,367.86,392.19],'output_cad_mm':[127.65,366.01,284.19],'ratio_measured':False,'joint_coordinate':'driven output shaft; motor stator fixed to chassis'},'arm_axes':'base vertical belt output, shoulder/elbow/wrist X axes inferred; first three pivots from repeated shells, wrist pivot estimated','pitch':'forward firing assembly and camera on coaxial motor/bearing pivot; component map and pivot inferred from STL, range not calibrated','camera':'Webots simulated camera only; no physical camera is declared','mass_kg':{'chassis':20,'wheel':.5,'arm_link':.5},'physical_acceptance':False}})
    # Honest geometry projection for the library poster (no generated illustration).
    sample_indices=np.arange(0,count,10); p=transform(np.asarray(raw['vertices'][sample_indices,0,:])); sample_groups=triangle_group[sample_indices]; right=np.array([.8,.6,0]); up=np.array([-.3,.4,.866]); depth=np.cross(right,up); xy=np.stack([p@right,p@up],1); xy-=xy.min(0);xy*=430/max(np.ptp(xy,axis=0));xy+=35;xy[:,1]=490-xy[:,1]
    order=np.argsort(p@depth);xy=xy[order].astype(int);shade=(.7+.3*(p[order]@depth-(p@depth).min())/np.ptp(p@depth)).clip(.65,1.0)
    palette=np.tile(np.array([.0901960784,.0980392157,.1137254902]),(len(names),1))
    rgb=(palette[sample_groups[order]]*shade[:,None]*255).clip(0,255).astype(np.uint8)
    canvas=np.full((525,525,3),245,dtype=np.uint8);canvas[xy[:,1],xy[:,0]]=rgb;Image.fromarray(canvas).save(public/(args.asset_prefix+'.webp'))
    joint_names=[*list(anchors)[:4],*[j['name'] for chain in arm_chains.values() for j in chain],'gimbal_yaw','gimbal_pitch']
    motors=[{'name':name+'_motor','model':'DJI_M3508','bus':'can0','id':i,'joint':name,'ratio':1.,'direction':1,'encoder_offset_rad':0.} for i,name in enumerate(joint_names[:4],1)]
    for side_index,chain in enumerate(arm_chains.values()):
        motors.extend({'name':j['name']+'_motor','model':j['model'],'bus':'can1','id':i,'joint':j['name'],'ratio':1.,'direction':1,'encoder_offset_rad':0.,'protocol_config':{'master_id':0}} for i,j in enumerate(chain,1+4*side_index))
    # Existing native-control declarations are authored separately from geometry.
    # Rebuild must not replace the installed controller, receiver or gimbal profile.
    config_path=args.definition
    if config_path is not None and config_path.exists():
        config=json.loads(config_path.read_text())
        config['hardware']['devices']['joints']=joint_names
        save(config_path,config)
    from build_heavy_webots_display import build
    build(modeldir)
    print('Generated full-resolution model, four wheel joints, two four-axis arms (8 configured motors), upper yaw, and camera pitch',flush=True)
if __name__=='__main__':main()
