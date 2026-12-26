#!/usr/bin/env python3
"""Actual Webots -> JPEG -> isolated OpenCV, with editor saves and two same-port robots."""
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
    parser=argparse.ArgumentParser();parser.add_argument('--infantry',action='store_true');parser.add_argument('--skip-browser',action='store_true');args=parser.parse_args()
    root=Path(tempfile.mkdtemp(prefix='arena-camera-'))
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
} }
''')
    if args.infantry:
        model=root/'assets/robots/infantry/model';model.mkdir(parents=True)
        (root/'assets/simulation').symlink_to(REPO/'assets/simulation')
        proto=model/'Infantry.proto'
        for suffix in ['.proto','.editor.json']:
            shutil.copyfile(REPO/'assets/robots/infantry/model'/('Infantry'+suffix),proto.with_suffix(suffix))
        manifest=read(proto.with_suffix('.editor.json'))
        asset=manifest['visual']['url'].rsplit('/',1)[-1]
        for suffix in ['.glb','-edges.bin','-edges.json']:
            name=asset.replace('.glb',suffix);(dist/'assets/robots'/name).symlink_to(REPO/'frontend/public/assets/robots'/name)
    sys.path.insert(0,str(REPO/'tools/preview'))
    from export_webots_model import export, fingerprint
    import trimesh
    import contextlib
    if not args.infantry:
        with contextlib.redirect_stdout(io.StringIO()): export(proto,dist/'assets/robots')
    (root/'project/worlds').mkdir(parents=True)
    (root/'project/worlds/empty.wbt').write_text('''#VRML_SIM R2025a utf8
WorldInfo { basicTimeStep 10 gravity 0 coordinateSystem "ENU" }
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
    consumer.write_text('''import json,os,time,urllib.request
from pathlib import Path
import cv2
import numpy as np
camera=next(iter(json.loads(os.environ['ARENA_CAMERAS']).values()))
frames=[]
end=time.monotonic()+15
while len(frames)<5 and time.monotonic()<end:
 try:
  with urllib.request.urlopen(camera['frame_url'],timeout=1) as response:
   data=response.read();sequence=int(response.headers['X-Arena-Sequence'])
  image=cv2.imdecode(np.frombuffer(data,dtype=np.uint8),cv2.IMREAD_COLOR)
  assert image is not None and image.shape[:2]==(120,160)
  frames.append({'sequence':sequence,'rgb':image[60,80,::-1].tolist(),'shape':list(image.shape),'color_counts':[int(((image[:,:,channel].astype(int)>image[:,:,(channel+1)%3].astype(int)+40)&(image[:,:,channel].astype(int)>image[:,:,(channel+2)%3].astype(int)+40)).sum()) for channel in [2,1,0]]})
  Path('/work/sample.jpg').write_bytes(data)
 except (OSError,AssertionError):time.sleep(.1);continue
 time.sleep(.15)
assert len(frames)==5
cap=cv2.VideoCapture(camera['stream_url'],cv2.CAP_FFMPEG)
ok,image=cap.read();cap.release()
assert ok and image.shape[:2]==(120,160)
Path('/work/result.json').write_text(json.dumps({'frames':frames,'mjpeg_read':ok,'camera_urls':camera,'robot':os.environ['ARENA_ROBOT_ID']}))
Path('/work/ready').touch()
while True:time.sleep(1)
''')
    save('robot.json',{'config_version':1,'id':'camera-rig','model':{'prototype':str(proto)},'can_buses':[],'serial_ports':[],'programs':[{'id':'vision','purpose':'vision','command':['/usr/bin/python3','/opt/robot/consumer.py'],'interfaces':['image'],'ready_file':'/work/ready','startup_timeout_ms':20000}],'read_only_mounts':[{'source':str(consumer),'target':'/opt/robot/consumer.py'}],'hardware':{'devices':{'schema_version':1,'joints':[],'motors':[],'command_timeout_ms':100,'sample_timeout_ms':100}},'interfaces':{'can':[],'serial':[],'network':[{'name':'image','protocol':'tcp','address':'127.0.0.1','port':19090}],'components':{},'programs':{'vision':['image']}}})
    if args.infantry:
        robot=read(root/'robot.json');base=read(REPO/'configs/robots/infantry.json')
        robot['model']={**base['model'],'prototype':str(proto)};robot['hardware']=base['hardware'];robot['can_buses']=base['can_buses'];robot['serial_ports']=base['serial_ports']
        robot['interfaces']['can']=[{'name':name,'bitrate':1000000} for name in robot['can_buses']]
        robot['interfaces']['serial']=[{'name':name,'baud_rate':115200,'data_bits':8,'stop_bits':1,'parity':'none'} for name in robot['serial_ports']]
        save('robot.json',robot)
    env=os.environ.copy();env['ARENA_WEB_DIST']=str(dist)
    log=(root/'runtime.log').open('w')
    runtime=subprocess.Popen([str(REPO/'target/debug/arena-runtime'),'--config',str(root/'platform.json'),'--state-directory',str(root/'state')],stdout=log,stderr=subprocess.STDOUT,env=env)
    result={'passed':False,'evidence_directory':str(root),'native_control_started':False,'fixture_model':'current-full-Infantry.proto' if args.infantry else 'CameraRig.proto'}
    def api(path,body=None,method=None):
        request=urllib.request.Request(f'http://127.0.0.1:{port}/api/v1/'+path,data=json.dumps(body).encode() if body is not None else None,method=method,headers={'Content-Type':'application/json'})
        try:
            with urllib.request.urlopen(request,timeout=30) as r:return json.load(r)
        except urllib.error.HTTPError as error:
            raise RuntimeError(path+': '+error.read().decode()) from error
    def operation(path):
        op=api(path,{},'POST');done=wait(lambda: (o if (o:=api('operations/'+op['id']))['state'] in ('completed','failed') else None),60);assert done['state']=='completed',done
    try:
        def online():
            try:return api('health')
            except OSError:return None
        wait(online,10)
        base=api('definitions/camera-rig%3Aunversioned/variants')[0]
        spec=base['spec'];spec['name']='仿真相机';spec['entries']={'component:eye':{'name':'前视相机','kind':'component','component_type':'camera','camera':{'enabled':True,'width':160,'height':120,'fps':10,'fov_deg':60,'mount':{'parent':'GIMBAL_PITCH_LINK' if args.infantry else 'MOUNT','translation_m':[.35,0,.05] if args.infantry else [.3,0,.4],'rotation':[0,0,1,0]}}}};spec['parts']={'component:eye':[]};spec['interfaces']['components']={'component:eye':{'interface':'image'}}
        variant=api('definitions/camera-rig%3Aunversioned/variants/capture',{'revision':None,'spec':spec},'PUT');result['published_camera_proto']=variant['prototype']
        assert 'Camera { name "arena_camera_eye"' in (proto.parent/variant['prototype']).read_text()
        ws=api('project');key=ws['scenes'][0]['key'];doc=api('project/scenes/'+key);template=next(t['key'] for t in ws['templates'] if t['variant_id']=='capture')
        for robot in doc['document']['robots']:robot['template']=template;robot['model_revision']=variant['revision']
        saved=api('project/scenes/'+key,{'revision':doc['revision'],'document':doc['document']},'PUT');api('project/scenes/'+key+'/load',{'revision':saved['revision']},'POST')
        for phase in ['red-blue','green-blue']:
            operation('scene/start');s=api('status')['scene'];assert s['physics_running'] and all(r['devices_ready'] for r in s['robots'])
            generation=s['robots'][0]['isolation']['generation'];run=root/'state/camera-test'/generation
            images={name:read(run/name/'work/result.json') for name in ['a','b']};assert all(images.values()),images
            for image in images.values():assert len({f['sequence'] for f in image['frames']})>1 and image['mjpeg_read']
            a,b=[images[name]['frames'][-1]['rgb'] for name in ['a','b']]
            if args.infantry:
                assert images['b']['frames'][-1]['color_counts'][2]>30,images
                assert images['a']['frames'][-1]['color_counts'][0 if phase=='red-blue' else 1]>30,images
            else:
                assert b[2]>b[0]+40 and b[2]>b[1]+40,images
                if phase=='red-blue':assert a[0]>a[1]+40 and a[0]>a[2]+40,images
                else:assert a[1]>a[0]+40 and a[1]>a[2]+40,images
            result[phase]={'images':images,'network_namespaces':[r['isolation']['namespaces']['net'] for r in s['robots']]}
            assert len(set(result[phase]['network_namespaces']))==2
            for name in ['a','b']:shutil.copyfile(run/name/'work/sample.jpg',root/f'{phase}-{name}.jpg')
            operation('scene/stop')
            if phase=='red-blue':
                doc=api('project/scenes/'+key);doc['document']['objects'][0]['color']='#00ff00';saved=api('project/scenes/'+key,{'revision':doc['revision'],'document':doc['document']},'PUT');api('project/scenes/'+key+'/load',{'revision':saved['revision']},'POST')
        result['image_pipeline_passed']=True
        # UI verification runs after physics stopped, against this disposable backend only.
        if not args.skip_browser:subprocess.run(['node','tests/browser/devices/camera-capture-check.mjs',f'http://127.0.0.1:{port}',str(root)],cwd=REPO/'frontend',check=True,timeout=60)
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
