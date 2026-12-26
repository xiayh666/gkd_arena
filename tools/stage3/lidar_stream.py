#!/usr/bin/env python3
"""MID360 scans: actual Webots distances, scene reload, two robot namespaces."""
import argparse
import io
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import urllib.error
from lifecycle import wait, read
REPO=Path(__file__).resolve().parents[2]

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--docker',action='store_true');parser.add_argument('--skip-browser',action='store_true');args=parser.parse_args()
    root=Path(tempfile.mkdtemp(prefix='arena-lidar-'))
    print('Evidence:',root,flush=True)
    def save(name,value):
        path=root/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_text(json.dumps(value,indent=2))
    dist=root/'site';(dist/'assets/robots').mkdir(parents=True)
    for file in (REPO/'frontend/dist').iterdir():
        if file.name!='assets':(dist/file.name).symlink_to(file)
    for file in (REPO/'frontend/dist/assets').iterdir():
        if file.name not in ('robots','worlds'):(dist/'assets'/file.name).symlink_to(file)
    proto=root/'CameraRig.proto'
    proto.write_text('''#VRML_SIM R2025a utf8
PROTO CameraRig [
 field SFVec3f translation 0 0 0
 field SFRotation rotation 0 0 1 0
 field SFString name "camera-rig"
 field SFString controller "arena-webots"
 field MFString controllerArgs []
 field SFBool supervisor FALSE
] { Robot {
 translation IS translation rotation IS rotation name IS name
 controller IS controller controllerArgs IS controllerArgs supervisor IS supervisor
 children [ DEF MOUNT Solid { children [ DEF BODY Shape { appearance PBRAppearance { baseColor 0.17 0.18 0.21 roughness 1 metalness 0 } geometry Box { size 0.2 0.2 0.2 } } ] } ]
 boundingObject Box { size 0.2 0.2 0.2 } physics Physics { density -1 mass 1 }
} }
''')
    sys.path.insert(0,str(REPO/'tools/preview'))
    from export_webots_model import export, fingerprint
    import trimesh
    import contextlib
    with contextlib.redirect_stdout(io.StringIO()): export(proto,dist/'assets/robots')
    (root/'project/worlds').mkdir(parents=True)
    (root/'project/worlds/empty.wbt').write_text('''#VRML_SIM R2025a utf8
WorldInfo { basicTimeStep 10 gravity 9.81 coordinateSystem "ENU" }
Viewpoint { position -3 -4 4 orientation 0.3 0.5 0.8 2.1 }
Background { skyColor [ 0.1 0.1 0.1 ] }
DirectionalLight { direction -1 0 -1 intensity 2 }
''')
    # The source world and its editor mesh are the same floor, with verified bytes.
    field=root/'project/worlds/field.stl'
    floor=trimesh.creation.box(extents=[10,10,.01]);floor.apply_translation([0,0,-.02]);floor.export(field)
    world=root/'project/worlds/empty.wbt'
    world.write_text(world.read_text()+'DEF ARENA_FIELD Solid { children [ Shape { appearance PBRAppearance { baseColor 0.4 0.4 0.4 roughness 1 metalness 0 } geometry Mesh { url [ "field.stl" ] } } ] boundingObject Mesh { url [ "field.stl" ] } }\n')
    (dist/'assets/worlds').mkdir()
    shutil.copyfile(field,dist/'assets/worlds/camera-field.stl')
    save('project/worlds/empty.preview.json',{'world_text':world.read_text(),'mesh':'field.stl','mesh_fingerprint':fingerprint(field.read_bytes()),'url':'/assets/worlds/camera-field.stl'})
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    save('platform.json',{'config_version':1,'manager_bind':f'127.0.0.1:{port}','scene':'scene.json','webots':{'executable':'/usr/bin/webots','controller':str(REPO/'target/debug/arena-webots'),'headless':False,'startup_timeout_ms':60000}})
    save('scene.json',{'config_version':1,'id':'camera-test','world':'project/worlds/empty.wbt','robots':[{'id':name,'definition':'robot.json','translation_m':[0,y,0.1]} for name,y in [('a',-1),('b',1)]],'objects':[{'id':name,'geometry':{'kind':'box','size_m':[.3,.7,.9]},'translation_m':[2,y,.5],'yaw_rad':0,'color':color,'mass_kg':None} for name,y,color in [('red',-1,'#ff0000'),('blue',1,'#0000ff')]]})
    consumer=root/'consumer.py'
    consumer.write_text('''import json,os,time,urllib.request,math
from pathlib import Path
lidar=next(iter(json.loads(os.environ['ARENA_LIDARS']).values()))
scans=[];end=time.monotonic()+30;failures=0
while len(scans)<5 and time.monotonic()<end:
 try:
  with urllib.request.urlopen(lidar['scan_url'],timeout=2) as response:scan=json.load(response)
  assert scan['generation']==lidar['generation']
  if scans and scan['sequence']<=scans[-1]['sequence']:time.sleep(.03);continue
  assert scan['points'] and scan['imu']
  assert all(0<=p['offset_ns']<=scan['end_ns']-scan['begin_ns'] for p in scan['points'])
  assert all(a['time_ns']<b['time_ns'] for a,b in zip(scan['imu'],scan['imu'][1:]))
  pitch=[math.degrees(math.atan2(p['xyz_m'][2],math.hypot(*p['xyz_m'][:2]))) for p in scan['points']]
  assert min(pitch)>=-7.01 and max(pitch)<=52.01,(min(pitch),max(pitch))
  front=[p['xyz_m'][0] for p in scan['points'] if abs(p['xyz_m'][1])<.25 and abs(p['xyz_m'][2])<.2 and p['xyz_m'][0]>0]
  assert front,scan['sequence']
  scans.append({'sequence':scan['sequence'],'points':len(scan['points']),'imu':len(scan['imu']),'begin_ns':scan['begin_ns'],'end_ns':scan['end_ns'],'pitch_range':[min(pitch),max(pitch)],'front_x':sum(front)/len(front),'acceleration_g':scan['imu'][-1]['acceleration_g'],'offsets':sorted(set(p['offset_ns'] for p in scan['points']))})
  Path('/work/sample.json').write_text(json.dumps(scan))
 except (OSError,AssertionError) as error:
  if failures<3:print(repr(error),flush=True)
  failures+=1;time.sleep(.1);continue
assert len(scans)==5,scans
Path('/work/result.json').write_text(json.dumps({'scans':scans,'lidar':lidar,'robot':os.environ['ARENA_ROBOT_ID']}))
Path('/work/ready').touch()
while True:time.sleep(1)
''')
    save('robot.json',{'config_version':1,'id':'camera-rig','model':{'prototype':str(proto)},'can_buses':[],'serial_ports':[],'programs':[{'id':'vision','purpose':'vision','command':['/usr/bin/python3','/opt/robot/consumer.py'],'interfaces':['image'],'ready_file':'/work/ready','startup_timeout_ms':20000}],'read_only_mounts':[{'source':str(consumer),'target':'/opt/robot/consumer.py'}],'hardware':{'devices':{'schema_version':1,'joints':[],'motors':[],'command_timeout_ms':100,'sample_timeout_ms':100}},'interfaces':{'can':[],'serial':[],'network':[{'name':'image','protocol':'tcp','address':'127.0.0.1','port':19090}],'components':{},'programs':{'vision':['image']}}})
    if args.docker:
        robot=read(root/'robot.json')
        robot['read_only_mounts'] += [{'source':str(REPO/'tools/navigation'),'target':'/opt/robot/navigation'},{'source':'/home/arena/gkd/GKD.RoboNav','target':'/opt/robot/GKD.RoboNav'}]
        image={'kind':'docker_image','image':'xiayh/ros2-jazzy-gui:local'}
        entry=['/bin/bash','/opt/robot/navigation/ros-entry.sh']
        robot['programs'] += [
            {'id':'lidar-bridge','purpose':'other','execution':image,'command':entry+['python3','/opt/robot/navigation/mid360_bridge.py','--ready-file','/work/bridge-ready'],'interfaces':['image'],'ready_file':'/work/bridge-ready','startup_timeout_ms':60000},
            {'id':'navigation','purpose':'navigation','execution':image,'command':entry+['ros2','run','point_lio_ros','point_lio_node','--ros-args','--params-file','/opt/robot/GKD.RoboNav/src/gkd_nav_bringup/config/point_lio.yaml','-p','use_sim_time:=true'],'depends_on':['lidar-bridge'],'interfaces':['image']},
            {'id':'navigation-check','purpose':'other','execution':image,'command':entry+['python3','/opt/robot/navigation/mid360_probe.py'],'depends_on':['navigation'],'interfaces':['image'],'ready_file':'/work/ros2-ready','startup_timeout_ms':45000},
        ]
        robot['interfaces']['programs'].update({name:['image'] for name in ['lidar-bridge','navigation','navigation-check']})
        save('robot.json',robot)
    state=Path.home()/'.cache/arena-mid360-check' if args.docker else root/'state'
    state.mkdir(mode=0o700,parents=True,exist_ok=True)
    env=os.environ.copy();env['ARENA_WEB_DIST']=str(dist)
    log=(root/'runtime.log').open('w')
    runtime=subprocess.Popen([str(REPO/'target/debug/arena-runtime'),'--config',str(root/'platform.json'),'--state-directory',str(state)],stdout=log,stderr=subprocess.STDOUT,env=env)
    result={'passed':False,'evidence_directory':str(root),'native_control_started':False,'fixture_model':'CameraRig.proto'}
    def api(path,body=None,method=None):
        request=urllib.request.Request(f'http://127.0.0.1:{port}/api/v1/'+path,data=json.dumps(body).encode() if body is not None else None,method=method,headers={'Content-Type':'application/json'})
        try:
            with urllib.request.urlopen(request,timeout=30) as r:return json.load(r)
        except urllib.error.HTTPError as error:
            raise RuntimeError(path+': '+error.read().decode()) from error
    def operation(path):
        op=api(path,{},'POST');done=wait(lambda: (o if (o:=api('operations/'+op['id']))['state'] in ('completed','failed') else None),300);assert done['state']=='completed',done
    try:
        def online():
            try:return api('health')
            except OSError:return None
        wait(online,10)
        base=api('definitions/camera-rig%3Aunversioned/variants')[0]
        spec=base['spec'];spec['name']='MID360';spec['entries']={'component:lidar':{'name':'MID360','kind':'component','component_type':'lidar','lidar':{'enabled':True,'horizontal_resolution':1024,'vertical_resolution':64,'max_range_m':40,'mount':{'parent':'','translation_m':[.3,0,.4],'rotation':[0,0,1,0]}}}};spec['parts']={'component:lidar':[]};spec['interfaces']['components']={'component:lidar':{'interface':'image'}}
        variant=api('definitions/camera-rig%3Aunversioned/variants/capture',{'revision':None,'spec':spec},'PUT');result['published_camera_proto']=variant['prototype']
        assert 'Lidar { name' in (proto.parent/variant['prototype']).read_text()
        ws=api('project');key=ws['scenes'][0]['key'];doc=api('project/scenes/'+key);template=next(t['key'] for t in ws['templates'] if t['variant_id']=='capture')
        for robot in doc['document']['robots']:robot['template']=template;robot['model_revision']=variant['revision']
        saved=api('project/scenes/'+key,{'revision':doc['revision'],'document':doc['document']},'PUT');api('project/scenes/'+key+'/load',{'revision':saved['revision']},'POST')
        for phase in (['red-blue'] if args.docker else ['red-blue','green-blue']):
            operation('scene/start');s=api('status')['scene'];assert s['physics_running'] and all(r['devices_ready'] for r in s['robots'])
            generation=s['robots'][0]['isolation']['generation'];run=state/'camera-test'/generation
            data={name:read(run/name/'work/result.json') for name in ['a','b']}
            assert all(data.values()),data
            if args.docker:
                result.setdefault('ros2',{})[phase]={name:read(run/name/'work/ros2-result.json') for name in ['a','b']}
                assert all(report['passed'] for report in result['ros2'][phase].values())
            for name,expected in [('a',1.55 if phase=='red-blue' else 2.55),('b',1.55)]:
                scans=data[name]['scans']
                assert len({scan['sequence'] for scan in scans})==5
                assert all(abs(scan['front_x']-expected)<.025 for scan in scans),(name,expected,scans)
                assert all(scan['offsets']==[20000000,40000000,60000000,80000000,100000000] for scan in scans)
                assert abs(scans[-1]['acceleration_g'][2]-1)<.02,scans[-1]
            result[phase]={'scans':data,'network_namespaces':[r['isolation']['namespaces']['net'] for r in s['robots']]}
            assert len(set(result[phase]['network_namespaces']))==2
            for name in ['a','b']:shutil.copyfile(run/name/'work/sample.json',root/f'{phase}-{name}.json')
            operation('scene/stop')
            if phase=='red-blue':
                doc=api('project/scenes/'+key);doc['document']['objects'][0]['translation_m'][0]=3;saved=api('project/scenes/'+key,{'revision':doc['revision'],'document':doc['document']},'PUT');api('project/scenes/'+key+'/load',{'revision':saved['revision']},'POST')
        result['lidar_pipeline_passed']=True
        result['docker_ros2_test']=args.docker
        # UI verification runs after physics stopped, against this disposable backend only.
        if not args.skip_browser:subprocess.run(['node','tests/browser/devices/lidar-config-check.mjs',f'http://127.0.0.1:{port}',str(root)],cwd=REPO/'frontend',check=True,timeout=90)

        result['passed']=True
    except Exception as error:
        result['passed']=False
        result['error']=repr(error);raise
    finally:
        try:operation('scene/stop')
        except Exception:pass
        runtime.terminate()
        try:runtime.wait(timeout=10)
        except subprocess.TimeoutExpired:runtime.kill();runtime.wait()
        save('report.json',result);log.close()
    print(json.dumps(result,indent=2))
if __name__=='__main__':main()
