#!/usr/bin/env python3
"""Real sentry/Webots -> native RoboNav, without Docker, ROS, native motor control."""
from pathlib import Path
import json, os, socket, subprocess, sys, tempfile, time, urllib.request
REPO=Path(__file__).resolve().parents[2]
ROOT=Path(tempfile.mkdtemp(prefix='arena-native-navigation-'))
print('Evidence:',ROOT,flush=True)
base='http://127.0.0.1:17900/api/v1/'
variant=next(v for v in json.load(urllib.request.urlopen(base+'definitions/infantry%3A1.0.3/variants'))if v['id']=='sentry')
robot=json.loads((REPO/'configs/robots/infantry.json').read_text())
for mount in robot.get('read_only_mounts',[]):mount['source']=str((REPO/'configs/robots'/mount['source']).resolve())
robot['model']['prototype']=str(REPO/'assets/robots/infantry/model'/variant['prototype'])
workspace=Path('/home/arena/gkd/GKD.RoboNav')
program={'id':'navigation','purpose':'navigation','execution':{'kind':'native'},'files':[{'source':str(workspace),'target':'/opt/robot/GKD.RoboNav'}],
 'command':['/usr/bin/python3','/opt/robot/GKD.RoboNav/tools/arena_source.py','--lidar','mid360','--binary','/opt/robot/GKD.RoboNav/target/release/robonav','--config','/opt/robot/GKD.RoboNav/configs/sentry.json'],
 'interfaces':['navigation_data'],'depends_on':[],'ready_file':'/work/navigation-ready','startup_timeout_ms':60000}
robot['programs']=[program]
robot['interfaces']=variant['spec']['interfaces'];robot['interfaces']['programs']={'navigation':['navigation_data']}
l=variant['spec']['entries']['component:mid360']['lidar']
robot['hardware']['lidars']=[{'name':'mid360','device':'arena_lidar_mid360','horizontal_resolution':l['horizontal_resolution'],'vertical_resolution':l['vertical_resolution'],'max_range_m':l['max_range_m'],'interface':'navigation_data','address':'127.0.0.1','port':19090}]
(ROOT/'robot.json').write_text(json.dumps(robot))
(ROOT/'scene.json').write_text(json.dumps({'config_version':1,'id':'native-navigation-check','world':str(REPO/'assets/simulation/infantry/1.0.2/worlds/ordinary.wbt'),'robots':[{'id':'sentry','definition':'robot.json','translation_m':[-2,-2,.02],'yaw_rad':0}]}))
with socket.socket()as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
(ROOT/'platform.json').write_text(json.dumps({'config_version':1,'manager_bind':f'127.0.0.1:{port}','scene':'scene.json','webots':{'executable':'/usr/bin/webots','controller':str(REPO/'target/debug/arena-webots'),'headless':False,'startup_timeout_ms':120000}}))
log=(ROOT/'runtime.log').open('w');process=subprocess.Popen([str(REPO/'target/debug/arena-runtime'),'--config',str(ROOT/'platform.json'),'--state-directory',str(Path.home()/'.cache/arena-native-navigation-check')],stdout=log,stderr=subprocess.STDOUT)
sys.path.insert(0,str(REPO/'tools/stage3'));from lifecycle import wait
browser_process=None
browser_log=None
result={'passed':False,'native_motor_control_started':False,'ros_required':False,'docker_required':False}
def api(path,body=None):
 req=urllib.request.Request(f'http://127.0.0.1:{port}/api/v1/'+path,data=json.dumps(body).encode()if body is not None else None,headers={'Content-Type':'application/json'})
 with urllib.request.urlopen(req,timeout=3)as r:return json.load(r)
def online():
 try:return api('health')
 except OSError:return None
def operation(path):
 op=api(path,{});end=wait(lambda:(v if(v:=api('operations/'+op['id']))['state']in ['completed','failed']else None),180);assert end['state']=='completed',end
try:
 wait(online,10)
 if '--browser' in sys.argv:
  ready=ROOT/'browser-ready'
  environment=dict(os.environ,ARENA_NAVIGATION_TEST_API=f'http://127.0.0.1:{port}',ARENA_NAVIGATION_TEST_OUTPUT=str(ROOT/'browser'),ARENA_NAVIGATION_TEST_READY=str(ready))
  browser_log=(ROOT/'browser.log').open('w')
  browser_process=subprocess.Popen(['node','tests/browser/navigation/navigation-view-check.mjs'],cwd=REPO/'frontend',env=environment,stdout=browser_log,stderr=subprocess.STDOUT)
  wait(lambda:ready.exists(),90)
 operation('scene/start');scene=api('status')['scene'];assert scene['physics_running']
 generation=scene['robots'][0]['isolation']['generation']
 work=Path.home()/'.cache/arena-native-navigation-check/native-navigation-check'/generation/'sentry/work'
 def latest():
  try:
   r=json.loads((work/'navigation.json').read_text());g=r.get('grid')
   return r if r['state']=='tracking' and r['processed_scans']>=10 and g and 100 in g['data'] else None
  except (OSError,ValueError):return None
 r=wait(latest,30);g=r['grid'];assert len(g['data'])==g['width']*g['height'];assert all(v in [0,100]for v in g['data'])
 result.update(passed=True,state=r['state'],processed_scans=r['processed_scans'],matched_points=r['matched_points'],map_points=r['map_points'],position_m=r['position_m'],grid={'width':g['width'],'height':g['height'],'resolution':g['resolution'],'hit_cells':g['data'].count(100)},program_ids=[p['id']for p in robot['programs']])
 (ROOT/'navigation.json').write_text(json.dumps(r))
 view=api('robots/sentry/navigation');assert view['available'] and view['snapshot']['pointcloud'] and view['snapshot']['trajectory']
 result['public_view']={'available':True,'points':len(view['snapshot']['pointcloud']),'trajectory':len(view['snapshot']['trajectory'])}
 if browser_process is not None:
  assert browser_process.wait(timeout=120)==0,(ROOT/'browser.log').read_text()
  result['browser']=json.loads((ROOT/'browser/report.json').read_text())

finally:
 if browser_process is not None and browser_process.poll()is None:browser_process.terminate();browser_process.wait(timeout=5)
 if browser_log is not None:browser_log.close()
 try:operation('scene/stop')
 except Exception as error:result['stop_error']=str(error)
 process.terminate();process.wait(timeout=10);log.close();(ROOT/'report.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
