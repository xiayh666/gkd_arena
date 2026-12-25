#!/usr/bin/env python3
"""Build the current STEP heavy, wrist connectors and an independent head body.

No automatic magnetic capture, motor commands or world pose mutation. Dynamics,
coil strength and contact tolerances are explicit simulation development values.
"""
import json
from pathlib import Path
import struct
import sys
import numpy as np
from scipy.spatial.transform import Rotation
from optimize_heavy_meshes import fingerprint
from build_heavy_step_geometry import glb

ROOT = Path(__file__).resolve().parents[2]
sys.path.append(str(ROOT / '.local/device-cad/lib/python3.14/site-packages'))
import fast_simplification


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')


def build():
    source = ROOT / 'assets/robots/assembly27/step-new'
    out = ROOT / 'assets/robots/assembly27/1.0.6/model'
    out.mkdir(parents=True, exist_ok=True)
    report = json.loads((source / 'report.json').read_text())
    data = (source / 'full.glb').read_bytes()
    length = struct.unpack_from('<I', data, 12)[0]
    g = json.loads(data[20:20 + length]); binary = data[28 + length:]
    def accessor(index):
        a = g['accessors'][index]; v = g['bufferViews'][a['bufferView']]
        dtype, width = ('<f4', 3) if a['type'] == 'VEC3' else ('<u4', 1)
        return np.frombuffer(binary, dtype, a['count'] * width, v.get('byteOffset', 0)).reshape(-1, width)
    vertices, faces = [], []
    hashes = {}; lod = []
    for i, mesh in enumerate(g['meshes']):
        primitive = mesh['primitives'][0]
        points = accessor(primitive['attributes']['POSITION']); triangles = accessor(primitive['indices']).reshape(-1, 3)
        vertices.append(points); faces.append(triangles)
        path = out / f'body-{i}-display.obj'
        if path.exists():
            hashes[path.name] = fingerprint(path.read_bytes())
            lod.append({'mesh':i,'source':len(triangles),'display':sum(line.startswith('f ') for line in path.open())})
            continue
        # Keep a reproducible display LOD separately from the exact browser mesh.
        p, f = points, triangles
        if len(f) > 100:
            for reduction in [.9, .75, .5]:
                candidate, cf = fast_simplification.simplify(points, triangles.astype(np.int32), target_reduction=reduction, agg=5.)
                error = float(np.max(abs(np.stack([candidate.min(0), candidate.max(0)]) - np.stack([points.min(0), points.max(0)]))))
                if error <= .0002:
                    p, f = candidate, cf; break
        with path.open('w') as stream:
            np.savetxt(stream, p, fmt='v %.9g %.9g %.9g')
            tri = p[f].astype(float); normal = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]); normal /= np.maximum(np.linalg.norm(normal, axis=1)[:, None], 1e-30)
            np.savetxt(stream, normal, fmt='vn %.9g %.9g %.9g')
            for j, (a, b, c) in enumerate(f + 1, 1): stream.write(f'f {a}//{j} {b}//{j} {c}//{j}\n')
        hashes[path.name] = fingerprint(path.read_bytes())
        lod.append({'mesh': i, 'source': len(triangles), 'display': len(f)})
    from heavy_collision_meshes import build_meshes
    collision_meshes, _ = build_meshes(out, vertices, faces, report)
    items = report['instances']
    convert = np.eye(4); convert[:3, :3] = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]
    minimum = min((vertices[i['mesh']] @ np.array(i['matrix']).reshape(4,4).T[:3,:3].T + np.array(i['matrix']).reshape(4,4).T[:3,3])[:,1].min() for i in items if i['base_installed'])
    convert[2,3] = -minimum
    matrices = {i['id']: convert @ np.array(i['matrix']).reshape(4,4).T for i in items}
    def world_points(i):
        m = matrices[i['id']]; return vertices[i['mesh']] @ m[:3,:3].T + m[:3,3]
    def center(i):
        p = world_points(i); return (p.min(0) + p.max(0)) / 2
    def find(suffix):
        selected = [i for i in items if i['source_path'].endswith(suffix)]
        assert len(selected) == 1, suffix
        return selected[0]
    groups = {'chassis': [], 'detached_head': []}
    anchors = {'chassis': np.zeros(3)}; axes = {}; parents = {}; connectors = {}; mapping = {}
    wheel_items = [i for i in items if i['source_path'].rsplit('/',1)[-1].startswith(('重装右手麦轮-', '重装左手麦轮-'))]
    assert len(wheel_items) == 4
    for i in wheel_items:
        p = center(i); name = 'wheel_' + ('f' if p[1] > 0 else 'b') + ('l' if p[0] < 0 else 'r')
        groups[name] = [i]; anchors[name] = p; axes[name] = np.array([1.,0,0]); parents[name] = 'chassis'; mapping[i['id']] = name
    for side, number in [('left',2),('right',3)]:
        prefix = f'机械臂-{number}/'
        arm = [i for i in items if '/' + prefix in i['source_path']]
        base_motor = find(prefix + '电机4340-6'); shoulder = find(prefix + '8009-2'); elbow = find(prefix + '电机4340-1'); wrist = find(prefix + '4310 减速电机1.1-1')
        motor_center = center(base_motor); output = center(find(prefix + '联动限位带轮J3小-4'))
        assert .105 < np.linalg.norm((motor_center - output)[:2]) < .111
        fixed = f'arm_{side}_base_drive'; groups[fixed] = []; anchors[fixed] = np.zeros(3); parents[fixed] = 'chassis'
        names = [f'arm_{side}_{joint}' for joint in ('base','shoulder','elbow','wrist')]
        for j,name in enumerate(names):
            groups[name] = []; parents[name] = 'chassis' if j == 0 else names[j-1]
        anchors[names[0]] = output; axes[names[0]] = np.array([0.,0,1])
        for joint,motor in zip(names[1:], [shoulder,elbow,wrist]):
            anchors[joint] = center(motor)
            axis = matrices[motor['id']][:3,1]; axes[joint] = axis / np.linalg.norm(axis)
        for i in arm:
            # STEP part numbers are specific to the pinned assembly. Shared
            # fasteners are assigned by occurrence, never by centroid height.
            k = i['mesh']
            if i is base_motor or k in {81,82,83,102,104,105,106,112,122}:
                name = fixed
            elif k in {87,99,103,113,114,115,116,119,120,121,123}:
                name = names[0]
            elif k in {84,85,86,88,89,90,91,92,97,98,100,101,109,117,118} and not (k in {97,98} and center(i)[1]>0):
                name = names[1]
            elif k in {93,94,95,96,97,98,107,108,110,111,124,126,131,132} and not (k==96 and center(i)[1]>0):
                name = names[2]
            elif k in {96,125,127,128,129,130}:
                name = names[3]
            else:
                raise ValueError(i['source_path'])
            groups[name].append(i); mapping[i['id']] = name
        end = find(prefix + '电磁铁固定-1')
        # Local +Y of the cone points out of the socket. The magnet's
        # local origin is its nose, and its +Y points back into the wrist.
        socket = find('导向圆锥-' + ('2' if side=='left' else '1'))
        tip, cone = matrices[end['id']], matrices[socket['id']]
        connectors[side] = dict(datum=tip[:3,3], socket=cone[:3,3]+.014*cone[:3,1],
                                normal=-tip[:3,1], socket_normal=cone[:3,1],
                                wrist=names[3], source_instance=end['id'], socket_instance=socket['id'])
    # Upper shoulder semicircle from the rear-facing folded pose. Folded wrist contact angles
    # depend on pose and are not shoulder stops. Other axes retain clearance.
    # Webots hinge stops must be strictly inside (-pi, pi).
    ranges = {'arm_left_base':(-43,31), 'arm_right_base':(-47,54)}
    for side in ('left','right'):
        for joint_name,limits in [('shoulder',(0,179.999)),('elbow',(0,165)),('wrist',(-120,38))]:
            ranges[f'arm_{side}_{joint_name}'] = limits
    travel = {key: np.deg2rad(value).round(10).tolist() for key,value in ranges.items()}
    head = [i for i in items if not i['base_installed']]
    head_points = np.concatenate([world_points(i) for i in head]); head_center = (head_points.min(0)+head_points.max(0))/2
    # Loose head on the ground beside the robot, never pre-attached.
    head_offset = np.array([.65,0,.015-head_points[:,2].min()])
    anchors['detached_head'] = head_center + head_offset
    for i in items:
        if not i['base_installed']:
            groups['detached_head'].append(i); mapping[i['id']] = 'detached_head'
        elif i['id'] not in mapping:
            groups['chassis'].append(i); mapping[i['id']] = 'chassis'
    assert sum(map(len,groups.values())) == len(items)
    nodes = []; group_nodes = {}; mesh_nodes = []
    for name, members in groups.items():
        group_nodes[name] = len(nodes); nodes.append({'name': name, 'translation': anchors[name].tolist(), 'children': []})
        for i in members:
            m = matrices[i['id']].copy(); m[:3,3] -= anchors[name]
            if name == 'detached_head': m[:3,3] += head_offset
            node = {'name': f'{name}_instance_{i["id"]}_visual', 'mesh': i['mesh'], 'matrix': m.T.reshape(-1).tolist(), 'extras': {'source_path':i['source_path'], 'step_id':i['id']}}
            nodes[group_nodes[name]]['children'].append(len(nodes)); mesh_nodes.append(node); nodes.append(node)
    for name,parent in parents.items():
        nodes[group_nodes[parent]]['children'].append(group_nodes[name])
        nodes[group_nodes[name]]['translation'] = (anchors[name]-anchors[parent]).tolist()
    nodes.append({'name':'gltf-y-up','rotation':[-2**-.5,0,0,2**-.5], 'children':[group_nodes['chassis'], group_nodes['detached_head']]})
    visual_gltf = dict(g); visual_gltf['nodes'] = nodes; visual_gltf['scenes'] = [{'nodes':[len(nodes)-1]}]
    public = ROOT/'frontend/public/assets/robots'; asset = public/'heavy-1.0.6.glb'; result = glb(visual_gltf,binary); asset.write_bytes(result)
    nums = lambda x: ' '.join(f'{v:.12g}' for v in x)
    def pose(matrix):
        rv=Rotation.from_matrix(matrix[:3,:3]).as_rotvec();angle=np.linalg.norm(rv);axis=rv/angle if angle>1e-12 else np.array([0.,0,1.])
        return f'translation {nums(matrix[:3,3])} rotation {nums(axis)} {angle:.12g}'
    def shapes(name):
        text=''
        for i in groups[name]:
            m=matrices[i['id']].copy();m[:3,3]-=anchors[name]
            if name=='detached_head':m[:3,3]+=head_offset
            text+=f'DEF INSTANCE_{i["id"]}_VISUAL Pose {{ {pose(m)} children [ Shape {{ castShadows FALSE appearance PBRAppearance {{ baseColor 0.0901960784 0.0980392157 0.1137254902 roughness 0.42 metalness 0.35 }} geometry Mesh {{ url [ "body-{i["mesh"]}-display.obj" ] }} }} ] }}\n'
        return text
    # Bake each rigid body's parts into one local triangle mesh. Preserve all
    # recesses and gaps; avoid hundreds of ODE collision objects per robot.
    from functools import lru_cache
    @lru_cache(None)
    def part_mesh(index):
        rows=(out/f'body-{index}-collision.obj').read_text().splitlines()
        v=np.array([line.split()[1:] for line in rows if line.startswith('v ')],float)
        f=np.array([line.split()[1:] for line in rows if line.startswith('f ')],int)
        return v,f

    def collision(name, extra=()):
        path=out/f'link-{name}-collision.obj'
        offset=0
        with path.open('w') as stream:
            for group in (name,*extra):
                for i in groups[group]:
                    m=matrices[i['id']].copy();m[:3,3]-=anchors[name]
                    if name=='detached_head':m[:3,3]+=head_offset
                    v,f=part_mesh(i['mesh'])
                    stream.write(f'# STEP {i["id"]}\n')
                    np.savetxt(stream,v@m[:3,:3].T+m[:3,3],fmt='v %.12g %.12g %.12g')
                    np.savetxt(stream,f+offset,fmt='f %d %d %d')
                    offset+=len(v)
        hashes[path.name]=fingerprint(path.read_bytes())
        return f'Mesh {{ url [ "{path.name}" ] }}'
    def magnet(side, passive=False):
        c=connectors[side]
        datum=c['socket']+head_offset if passive else c['datum']
        origin=anchors['detached_head' if passive else c['wrist']]
        normal=c['socket_normal' if passive else 'normal']
        lateral=np.array([1. if passive else -1.,0,0])
        frame=Rotation.from_matrix(np.column_stack((normal,lateral,np.cross(normal,lateral))))
        rv=frame.as_rotvec()
        rotation=nums(rv/np.linalg.norm(rv))+' '+str(float(np.linalg.norm(rv)))
        return f'DEF {side.upper()}_MAGNET_{"MATE" if passive else "ACTIVE"} Connector {{ translation {nums(datum-origin)} rotation {rotation} name "arm_{side}_{"head_socket" if passive else "magnet"}" model "heavy_head_{side}" type "{"passive" if passive else "active"}" autoLock FALSE isLocked FALSE snap FALSE distanceTolerance 0.004 axisTolerance 0.08 rotationTolerance 0.08 numberOfRotations 1 tensileStrength 150 shearStrength 100 }}\n'
    def joint(name):
        parent=parents[name];relative=anchors[name]-anchors[parent]
        children=shapes(name)
        children+=''.join(joint(child) for child,p in parents.items() if p==name and child in axes)
        for side,c in connectors.items():
            if c['wrist']==name:children+=magnet(side)
        if name.startswith('wheel_'):
            p=world_points(groups[name][0])-anchors[name]
            radius=float(np.sqrt(p[:,1]**2+p[:,2]**2).max());width=float(np.ptp(p[:,0]))
            bounding=f'Pose {{ rotation 0 1 0 1.5707963267948966 children [ Cylinder {{ radius {radius:.12g} height {width:.12g} }} ] }}';mass=.5
        else:
            bounding=collision(name);mass=.5
        stops = f'minStop {travel[name][0]} maxStop {travel[name][1]}' if name in travel else ''
        torque = 54 if name.endswith('_shoulder') else 12 if name.startswith('wheel_') else 10
        return f'HingeJoint {{ jointParameters HingeJointParameters {{ axis {nums(axes[name])} anchor {nums(relative)} dampingConstant 0.15 {stops} }} device [ RotationalMotor {{ sound "" name "{name}" maxVelocity 30 maxTorque {torque} }} PositionSensor {{ name "{name}_sensor" }} ] endPoint DEF {name.upper()}_LINK Solid {{ translation {nums(relative)} name "{name}" children [ {children} ] boundingObject {bounding} physics Physics {{ density -1 mass {mass} }} }} }}\n'
    text='''#VRML_SIM R2025a utf8
# New STEP heavy. Detached head is a separate rigid body, no automatic capture.
PROTO Heavy [
 field SFVec3f translation 0 0 0
 field SFRotation rotation 0 0 1 0
 field SFString name "heavy"
 field SFString controller "<none>"
 field MFString controllerArgs []
 field SFBool supervisor FALSE
 field SFVec3f headTranslation HEAD_INITIAL_TRANSLATION
 field SFRotation headRotation 0 0 1 0
] { Pose {
 translation IS translation
 rotation IS rotation
 children [
 DEF HEAVY_ROBOT Robot {
 name IS name
 controller IS controller
 controllerArgs IS controllerArgs
 supervisor IS supervisor
 children [ GPS { name "chassis_gps" } InertialUnit { name "chassis_imu" } Gyro { name "chassis_gyro" } Accelerometer { name "chassis_accelerometer" }
'''
    text=text.replace('HEAD_INITIAL_TRANSLATION', nums(anchors['detached_head']))
    text+=shapes('chassis')
    for name in groups:
        if name.endswith('_base_drive'):text+=shapes(name)
    text+=''.join(joint(name) for name,parent in parents.items() if parent=='chassis' and name in axes)
    text+='] boundingObject '+collision('chassis',tuple(name for name in groups if name.endswith('_base_drive'))) + ' physics Physics { density -1 mass 20 } }\n'
    text+=f'DEF DETACHED_HEAD Solid {{ translation IS headTranslation rotation IS headRotation name "heavy_detached_head" children [ {shapes("detached_head")} {magnet("left",True)} {magnet("right",True)} ] boundingObject {collision("detached_head")} physics Physics {{ density -1 mass 1.5 }} }}\n] }} }}\n'
    (out/'Heavy.proto').write_text(text)
    manifest={'schema_version':1,'prototype_fingerprint':fingerprint(text.encode()),'mesh_fingerprints':hashes,'glb_fingerprint':fingerprint(result),'model_revision':fingerprint(text.encode()),'component_names':{},'component_parts':{},'visual':{'url':'/assets/robots/heavy-1.0.6.glb','up_axis':'Z','nodes':list(groups),'triangles':report['instanced_triangles'],'source_sha256':report['source_sha256'],'source_kind':'webots_proto','model_revision':fingerprint(text.encode())}}
    for side,label in [('left','左臂'),('right','右臂')]:
        for joint_name,jlabel,model in [('base','基座','4310'),('shoulder','肩部','8009P'),('elbow','肘部','4310'),('wrist','腕部','4310')]:
            name=f'arm_{side}_{joint_name}';key=f'motor:{name}_motor';manifest['component_names'][key]=f'{label}·{jlabel} {model}'
            belongs=[name]+([f'arm_{side}_base_drive'] if joint_name=='base' else [])
            manifest['component_parts'][key]=[node['name'] for node in mesh_nodes if any(node['name'].startswith(part+'_instance_')for part in belongs)]
    save(out/'Heavy.editor.json',manifest)
    details={'source_sha256':report['source_sha256'],'groups':{name:[i['id']for i in members]for name,members in groups.items()},'anchors':{k:v.tolist()for k,v in anchors.items()},'connectors':{side:{'nose_m':c['datum'].tolist(),'socket_m':c['socket'].tolist(),'normal':c['normal'].tolist(),'socket_normal':c['socket_normal'].tolist(),'socket_instance':c['socket_instance'],'source_instance':c['source_instance'],'wrist':c['wrist']}for side,c in connectors.items()},'axes':{k:v.tolist() for k,v in axes.items()},'travel_rad':travel,'head_offset_m':head_offset.tolist(),'display_lod':lod,'collision_meshes':collision_meshes,'assumptions':{'coil_strength_N':[150,100],'distance_tolerance_m':.004,'angle_tolerance_rad':.08,'mass_kg':{'head':1.5,'link':.5,'chassis':20},'real_hardware_calibrated':False,'transmission_ratio_measured':False}}
    save(out.parent/'detachable.json',details)
    definition=json.loads((ROOT/'configs/robots/assembly27-1.0.6.json').read_text());definition['version']='1.0.6';definition['model']['prototype']='../../assets/robots/assembly27/1.0.6/model/Heavy.proto'
    h=definition['hardware'];h['devices']['joints']=[name for name in axes]
    motors=[m for m in h['devices']['motors'] if not m['joint'].startswith('gimbal_')]
    for side,index in [('left',4),('right',8)]:
        if not any(m['joint']==f'arm_{side}_wrist' for m in motors):
            m=next(m for m in motors if m['joint']==f'arm_{side}_elbow').copy();m.update(name=f'arm_{side}_wrist_motor',joint=f'arm_{side}_wrist',id=index,model='DM_J4310');motors.append(m)
    arm_ids = {f'arm_{side}_{joint}': 4*side_index + slot
               for side_index, side in enumerate(('left','right'))
               for slot, joint in enumerate(('base','shoulder','elbow','wrist'),1)}
    for m in motors:
        if m['joint'].startswith('wheel_'):
            m['bus']='can1'
        else:
            m['bus']='can0'
            m['id']=arm_ids[m['joint']]

    observer=next(program for program in definition['programs'] if program['id']=='observer')
    observer['interfaces']=['can1']
    observer['command']=observer['command'][:2]+['can1']
    h['devices']['motors']=motors
    h['electromagnets']=[{'name':f'arm_{side}_magnet','bus':'can0','command_id':768,'bit':bit}for bit,side in enumerate(['left','right'])]
    native=json.loads((ROOT/'controllers/heavy/configs/simulation-no-yaw.json').read_text());native['gimbal_enabled']=[False,False];native['arm_torque_limits']=[10,54,10,10,10,54,10,10]
    for side,index in [('left',3),('right',7)]:
        entry=next(a for a in native['arms']if a['name']==f'arm_{side}_elbow').copy();entry.update(name=f'arm_{side}_wrist',index=index)
        if not any(a['name']==entry['name'] for a in native['arms']):native['arms'].append(entry)
    # Native sockets are ordered by role: chassis, arms, gimbal.
    native['can_buses']=['can1','can0','can2']
    for entry in native['arms']:
        entry['index']=arm_ids[entry['name']]-1
        entry['min_rad'],entry['max_rad']=travel[entry['name']]
    from heavy_real2sim import sync, RECORD, planner_output
    sync(definition, native, json.loads(RECORD.read_text()))
    save(ROOT/'configs/heavy/real2sim.json',native)
    save(*planner_output(native))
    for mount in definition['read_only_mounts']:
        if mount['target']=='/opt/robot/heavy/config.json':mount['source']='../heavy/real2sim.json'
    save(ROOT/'configs/robots/assembly27-1.0.6.json',definition)
    print('Built STEP heavy: 12 motors, two active magnetic interfaces, independent loose head; source geometry retained')


if __name__=='__main__': build()
