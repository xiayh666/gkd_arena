#!/usr/bin/env python3
"""Full sentry PROTO -> isolated Docker RoboNav smoke; no native control or user scene changes."""
from pathlib import Path
import json,os,subprocess,socket,time,urllib.request,tempfile,sys
repo=Path(__file__).resolve().parents[2];root=Path(tempfile.mkdtemp(prefix='arena-sentry-'));print('Evidence:',root,flush=True)
variant=json.load(urllib.request.urlopen('http://127.0.0.1:17900/api/v1/definitions/infantry%3A1.0.3/variants'));variant=next(v for v in variant if v['id']=='sentry');robot=json.loads((repo/'configs/robots/infantry.json').read_text());spec=variant['spec'];key='component:mid360';l=spec['entries'][key]['lidar']
for mount in robot.get('read_only_mounts',[]):mount['source']=str((repo/'configs/robots'/mount['source']).resolve())
robot['model']['prototype']=str(repo/'assets/robots/infantry/model'/variant['prototype'])
robot['programs']=[p for p in spec['programs']if p['id']in ['lidar-bridge','navigation']]
for p in robot['programs']:
 if p.get('files')is None:p['files']=[]
 if p['id']=='navigation':p['command']=['/bin/bash','/opt/robot/navigation/ros-entry.sh','ros2','launch','gkd_nav_bringup','external_sensors.launch.py','robot_params:=/opt/robot/navigation/sentry.yaml']
robot['programs'].append({'id':'navigation-check','purpose':'other','execution':{'kind':'docker_image','image':'xiayh/ros2-jazzy-gui:local'},'command':['/bin/bash','/opt/robot/navigation/ros-entry.sh','python3','/opt/robot/navigation/mid360_probe.py','--terrain'],'depends_on':['navigation'],'ready_file':'/work/ros2-ready','startup_timeout_ms':45000})
robot['interfaces']=spec['interfaces'];robot['interfaces']['programs']={p['id']:p.get('interfaces',[])for p in robot['programs']}
robot['hardware']['lidars']=[{'name':'mid360','device':'arena_lidar_mid360','horizontal_resolution':l['horizontal_resolution'],'vertical_resolution':l['vertical_resolution'],'max_range_m':l['max_range_m'],'interface':'navigation_data','address':'127.0.0.1','port':19090}]
world=repo/'assets/simulation/infantry/1.0.2/worlds/ordinary.wbt'
(root/'robot.json').write_text(json.dumps(robot));(root/'scene.json').write_text(json.dumps({'config_version':1,'id':'sentry-check','world':str(world),'robots':[{'id':'sentry','definition':'robot.json','translation_m':[-2,-2,.02],'yaw_rad':0}]}))
with socket.socket()as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
(root/'platform.json').write_text(json.dumps({'config_version':1,'manager_bind':f'127.0.0.1:{port}','scene':'scene.json','webots':{'executable':'/usr/bin/webots','controller':str(repo/'target/debug/arena-webots'),'headless':False,'startup_timeout_ms':120000}}))
log=(root/'runtime.log').open('w');proc=subprocess.Popen([str(repo/'target/debug/arena-runtime'),'--config',str(root/'platform.json'),'--state-directory',str(Path.home()/'.cache/arena-mid360-check')],stdout=log,stderr=subprocess.STDOUT)
sys.path.insert(0,str(repo/'tools/stage3'));from lifecycle import wait
result={'passed':False,'prototype':variant['prototype'],'native_control_started':False,'model':'full Infantry sentry','mount':l['mount']}
def api(path,body=None):
 request=urllib.request.Request(f'http://127.0.0.1:{port}/api/v1/'+path,data=json.dumps(body).encode()if body is not None else None,headers={'Content-Type':'application/json'})
 with urllib.request.urlopen(request,timeout=3)as response:return json.load(response)
def online():
 try:return api('health')
 except OSError:return None
def operation(path):
 op=api(path,{});done=wait(lambda:(v if(v:=api('operations/'+op['id']))['state']in ['completed','failed']else None),180);assert done['state']=='completed',done
try:
 wait(online,10);operation('scene/start');s=api('status')['scene'];assert s['physics_running']
 r=s['robots'][0];generation=r['isolation']['generation'];run=Path.home()/'.cache/arena-mid360-check/sentry-check'/generation
 report=json.loads((run/'sentry/work/ros2-result.json').read_text());assert report['passed'];result.update(passed=True,ros2=report,devices_ready=r['devices_ready'],run_directory=str(run))
finally:
 try:operation('scene/stop')
 except Exception as error:result['stop_error']=str(error)
 proc.terminate();proc.wait(timeout=10);log.close();(root/'report.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
