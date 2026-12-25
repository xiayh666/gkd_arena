#!/usr/bin/env python3
"""Check full-resolution STEP ownership, physical sockets and control addresses."""
import json
from pathlib import Path
import struct, sys, re
import numpy as np

ROOT=Path(__file__).resolve().parents[2]


def main():
    source=ROOT/'assets/robots/assembly27/step-new'
    current=ROOT/'assets/robots/assembly27/1.0.6'
    report=json.loads((source/'report.json').read_text());details=json.loads((current/'detachable.json').read_text())
    old=(source/'full.glb').read_bytes();old_n=struct.unpack_from('<I',old,12)[0]
    new=(ROOT/'frontend/public/assets/robots/heavy-1.0.6.glb').read_bytes();n=struct.unpack_from('<I',new,12)[0]
    assert old[28+old_n:]==new[28+n:], 'Full-resolution geometry binary changed'
    g=json.loads(new[20:20+n]);nodes=g['nodes'];parent={c:i for i,node in enumerate(nodes)for c in node.get('children',[])}
    def matrix(i):
        node=nodes[i];m=np.array(node.get('matrix',np.eye(4).T.reshape(-1))).reshape(4,4).T.copy()
        if 'translation'in node:m[:3,3]=node['translation']
        if i in parent and nodes[parent[i]]['name']!='gltf-y-up':m=matrix(parent[i])@m
        return m
    meshes={node['extras']['step_id']:i for i,node in enumerate(nodes)if 'mesh'in node}
    assert len(meshes)==len(report['instances'])==449
    # Recover the fixed common CAD-Y -> Webots-Z mapping from any chassis item.
    reference=next(i for i in report['instances']if i['id']in details['groups']['chassis'])
    convert=matrix(meshes[reference['id']])@np.linalg.inv(np.array(reference['matrix']).reshape(4,4).T)
    maximum=0.
    for item in report['instances']:
        expected=convert@np.array(item['matrix']).reshape(4,4).T
        if not item['base_installed']:expected[:3,3]+=details['head_offset_m']
        maximum=max(maximum,float(np.max(abs(matrix(meshes[item['id']])-expected))))
    assert maximum<1e-10,maximum
    proto=(current/'model/Heavy.proto').read_text()
    assert proto.count('RotationalMotor {')==12
    assert proto.count('type "active"')==2 and proto.count('type "passive"')==2
    assert proto.count('snap FALSE')==4 and proto.count('autoLock FALSE')==4
    definition=json.loads((ROOT/'configs/robots/assembly27.json').read_text())
    motors=definition['hardware']['devices']['motors'];addresses=set()
    for m in motors:
        if m['joint'].startswith('wheel_'):
            assert m['bus']=='can1'
        else:
            assert m['bus']=='can0'
            side,joint=m['joint'].split('_')[1:]
            expected={'left':1,'right':5}[side]+['base','shoulder','elbow','wrist'].index(joint)
            assert m['id']==expected and m['protocol_config']['master_id']==[17,19,21,23,18,20,22,24][expected-1]
            address=m['protocol_config']['master_id'];assert address not in addresses;addresses.add(address)
            if m['joint'].endswith('_wrist'):assert m['model']=='DM_J4310'
    assert len(addresses)==8
    assert all(m['bus']=='can0'and m['command_id']==0x300 for m in definition['hardware']['electromagnets'])
    profile=json.loads((ROOT/'configs/heavy/real2sim.json').read_text())
    assert profile['can_buses']==['can1','can0','can2']
    assert {a['name']:a['index']+1 for a in profile['arms']}=={m['joint']:m['id'] for m in motors if m['bus']=='can0'}
    observer=next(p for p in definition['programs'] if p['id']=='observer')
    assert observer['interfaces']==['can1'] and observer['command'][-1]=='can1'
    limits={a['name']:[a['min_rad'],a['max_rad']] for a in profile['arms']}
    assert limits==details['travel_rad'] and len(limits)==8
    for side in ('left','right'):
        assert np.allclose(limits[f'arm_{side}_shoulder'],np.deg2rad([0,179.999]),rtol=0,atol=1e-9)
    assert len(details['collision_meshes'])==199
    for name,axis in details['axes'].items():
        joint=next(line for line in proto.splitlines() if f'name "{name}"' in line and 'HingeJointParameters' in line)
        actual=np.fromstring(joint.split('axis ')[1].split(' anchor')[0],sep=' ')
        direction={'base':[0,0,1],'shoulder':[-1,0,0],'elbow':[1,0,0],'wrist':[-1,0,0]}.get(name.split('_')[-1],[1,0,0])
        assert np.allclose(axis,direction) and np.allclose(actual,direction)
        if name in limits:
            lo,hi=limits[name]
            assert f'minStop {lo} maxStop {hi}' in joint
        else:
            assert 'minStop' not in joint
    assert len(re.findall('Cylinder { radius ',proto))==4
    assert all(.0762<float(r)<.0763 for r in re.findall(r'Cylinder { radius ([^ ]+)',proto))
    for name,ids in details['groups'].items():
        if name.startswith('wheel_') or name.endswith('_drive'):continue
        if name=='chassis':ids=ids+sum([v for k,v in details['groups'].items() if k.endswith('_drive')],[])
        path=current/'model'/f'link-{name}-collision.obj'
        assert path.name in proto
        with path.open() as stream:
            assert sorted(int(line.split()[-1]) for line in stream if line.startswith('# STEP '))==sorted(ids)
    if '--scan' in sys.argv:
        from scan_heavy_interference import scan_assembly
        scan_assembly(details,report['instances'],g,new[28+n:],{k:matrix(i) for k,i in meshes.items()})
    print(json.dumps({'passed':True,'instances':449,'triangles':report['instanced_triangles'],
                      'full_geometry_binary_unchanged':True,'world_transform_max_error':maximum,
                      'motors':12,'electromagnets':2,'head_independent':True,'feedback_addresses_unique':True},indent=2))


if __name__=='__main__':main()
