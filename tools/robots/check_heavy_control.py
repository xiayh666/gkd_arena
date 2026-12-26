#!/usr/bin/env python3
"""Isolated Heavy scene + dedicated controller via the official operator lease API.
Never sends CAN from the host or prints the input lease. Existing scenes remain unchanged.
"""
import json,math,os,re,signal,socket,subprocess,tempfile,time,urllib.request,sys
from pathlib import Path
REPO=Path(__file__).resolve().parents[2]
def save(p,d):p.write_text(json.dumps(d,indent=2)+'\n')
def read(p):
 try:return json.loads(p.read_text())
 except (OSError,ValueError):return {}
def wait(fn,seconds=30):
 end=time.monotonic()+seconds
 while time.monotonic()<end:
  r=fn()
  if r:return r
  time.sleep(.03)
 raise RuntimeError('Heavy verification timeout')
def main():
 root=Path(tempfile.mkdtemp(prefix='arena-heavy-control-'));print('Evidence:',root,flush=True)
 definition=json.loads((REPO/'configs/robots/assembly27.json').read_text())
 definition['model']['prototype']=str((REPO/'configs/robots'/definition['model']['prototype']).resolve())
 for mount in definition['read_only_mounts']:mount['source']=str((REPO/'configs/robots'/mount['source']).resolve())
 if '--reverse-encoder-fixture' in sys.argv:
  # Synthetic encoder polarity, transmission and offset in the isolated copy only.
  mount=next(m for m in definition['read_only_mounts'] if m['target']=='/opt/robot/heavy/config.json')
  profile=read(Path(mount['source']))
  motor=next(m for m in definition['hardware']['devices']['motors'] if m['joint']=='arm_left_elbow')
  axis=next(a for a in profile['arms'] if a['name']==motor['joint'])
  motor.update(direction=-1, ratio=2., encoder_offset_rad=-2.)
  axis.update(encoder_scale=-2., encoder_offset_rad=-2.)
  mount['source']=str(root/'reverse-encoder.json')
  save(Path(mount['source']),profile)
 pose_plan = None
 if '--replay-left' in sys.argv:
  from heavy_pose import project, apply_turns
  if '--reverse-encoder-fixture' in sys.argv:
   raise ValueError('use either measured or synthetic encoder data')
  mount=next(m for m in definition['read_only_mounts'] if m['target']=='/opt/robot/heavy/config.json')
  profile=read(Path(mount['source']))
  from heavy_real2sim import RECORD
  pose_plan=project(definition,profile,read(RECORD)['fold_reference'])
  apply_turns(definition,profile,pose_plan)
  mount['source']=str(root/'replay-profile.json')
  save(Path(mount['source']),profile)
 save(root/'robot.json',definition)
 original_world=REPO/'assets/simulation/infantry/1.0.2/worlds/ordinary.wbt'
 preview=json.loads(original_world.with_suffix('.preview.json').read_text())
 grounded='--grounded' in sys.argv
 worlds=root/'project/worlds';worlds.mkdir(parents=True)
 world=worlds/'world.wbt';text=original_world.read_text()
 if not grounded:text=text.replace('WorldInfo {','WorldInfo { gravity 0',1)
 for key in ['mesh']:
  old=preview[key];new=str((original_world.parent/old).resolve());text=text.replace(old,new);preview[key]=new
 old=preview['collision']['mesh'];new=str((original_world.parent/old).resolve());text=text.replace(old,new);preview['collision']['mesh']=new
 world.write_text(text);preview['world_text']=text;save(world.with_suffix('.preview.json'),preview)
 save(root/'scene.json',{'config_version':1,'id':'heavy-control-check','world':'project/worlds/world.wbt','robots':[{'id':'heavy','definition':'robot.json','translation_m':[-2,-2,.03]if grounded else [0,0,1],'yaw_rad':0}]})
 with socket.socket()as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
 save(root/'platform.json',{'config_version':1,'manager_bind':f'127.0.0.1:{port}','scene':'scene.json','webots':{'executable':'/usr/bin/webots','controller':str(REPO/'target/debug/arena-webots'),'headless':True,'startup_timeout_ms':120000}})
 log=(root/'runtime.log').open('w');process=subprocess.Popen([str(REPO/'target/debug/arena-runtime'),'--config',str(root/'platform.json'),'--state-directory',str(root/'state')],stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
 report={'passed':False,'controller':'gkd-heavyctrl','original_roboctrl_changed':False,'fixture_gravity':9.81 if grounded else 0,'evidence_directory':str(root)}
 def api(path,body=None):
  request=urllib.request.Request(f'http://127.0.0.1:{port}/api/v1/'+path,data=json.dumps(body).encode()if body is not None else None,headers={'Content-Type':'application/json'})
  with urllib.request.urlopen(request,timeout=5)as r:return json.load(r)
 def online():
  try:return api('health')
  except OSError:return None
 def operation(path):
  initial=api(path,{})
  inspected=False;began=time.monotonic()
  def poll():
   nonlocal inspected
   if path=='scene/start' and not inspected and time.monotonic()-began>12:
    inspected=True
    for p in Path('/proc').iterdir():
     if not p.name.isdigit():continue
     try:
      args=p.joinpath('cmdline').read_bytes()
      if str(root).encode() not in args or b'webots-bin' not in args:continue
      environment=dict(os.environ)
      for item in p.joinpath('environ').read_bytes().split(b'\0'):
       if item.startswith((b'DISPLAY=',b'XAUTHORITY=')):
        key,value=item.decode().split('=',1);environment[key]=value
      result=subprocess.run(['xwininfo','-root','-tree'],env=environment,capture_output=True,text=True,timeout=3)
      (root/'window-tree.txt').write_text(result.stdout)
      print('Webots load:',[line for line in p.joinpath('status').read_text().splitlines() if line.startswith(('State:','VmRSS:'))],result.stdout[:1800],flush=True)
     except OSError:pass
   item=api('operations/'+initial['id'])
   if item['state']=='failed':raise RuntimeError(item.get('message','operation failed'))
   return item if item['state']=='completed'else None
  return wait(poll,150)
 lease=None;sequence=0
 try:
  wait(online,15);operation('scene/start');state=api('status')['scene'];assert state['physics_running'],state
  try:
   api('projects/other/load',{})
   raise AssertionError('project switched while physics was running')
  except urllib.error.HTTPError as e:
   assert e.code==409
  report['project_switch_while_running_rejected']=True
  robot=state['robots'][0];assert robot['devices_ready'];assert any(p['id']=='heavyctrl'and p['phase']=='running'for p in robot['programs'])
  generated=next((root/'state/heavy-control-check').glob('*/webots/worlds/arena.wbt'));run=generated.parents[2]
  paths=re.findall(r'controllerArgs \[ "([^"\n]+)"',generated.read_text());physical=Path(paths[0]).parent/'physical.json';telemetry=run/'heavy/work/heavy-control.json'
  expected_joints=len(definition['hardware']['devices']['joints'])
  wait(lambda:len(read(physical).get('joints',{}))==expected_joints)
  wait(lambda:read(telemetry).get('feedback_frames',0)>100)
  assert read(telemetry)['state']=='no_force'
  buses=read(telemetry)['can_buses']
  assert buses==['can1','can0','can2'],buses
  report.update(program_running=True,physics_running=True,feedback_joints=expected_joints,
                can_topology=dict(zip(buses,['chassis','both-arms','gimbal'])))
  endpoint='robots/heavy/remotes/operator';lease=api(endpoint,{'action':'claim'})['lease']
  def send(values):
   nonlocal sequence
   sequence+=1;api(endpoint,{'action':'send','lease':lease,'sequence':sequence,'values':values})
  def hold(values,seconds):
   until=time.monotonic()+seconds
   while time.monotonic()<until:send(values);time.sleep(.02)
  neutral=[0,0,0,0,0,2,2,0,0,0,0,0,0]
  hold(neutral,.2);gesture=neutral.copy();gesture[4]=-660;gesture[11]=1;hold(gesture,.25);hold(neutral,.15)
  assert read(telemetry)['state']=='enabled',read(telemetry)
  results=[]
  arm_slots={m['id']-1:m['joint'] for m in definition['hardware']['devices']['motors'] if m['joint'].startswith('arm_')}
  def axis(slot):return next(a for a in read(telemetry)['axes'] if a['id']==slot+1)
  for index,name in arm_slots.items():
   p=neutral.copy();p[12]=index
   hold(p,.08);before=read(physical);start=axis(index)['position_rad'];direction=-1 if start>.6 else 1;p[4]=400*direction;hold(p,.65)
   # Release the jog at the original wall-clock deadline, then allow
   # the simulated servo to settle even when Webots runs below real time.
   p[4]=0
   deadline=time.monotonic()+8
   while read(physical)['simulation_time_s']-before['simulation_time_s']<.45 and time.monotonic()<deadline:
    hold(p,.04)
   after=read(physical);end=axis(index)['position_rad']
   assert direction*(end-start)>.015,{'joint':name,'delta':end-start,'controller':read(telemetry),'physical':after}
   physical_delta=after['joints'][name]['position_rad']-before['joints'][name]['position_rad']
   assert direction*physical_delta>.015, (name, direction, physical_delta)
   if '--reverse-encoder-fixture' in sys.argv and name=='arm_left_elbow':
    report['synthetic_reverse_encoder']={'joint_delta':physical_delta,'controller_delta':end-start}
   target=axis(index)['target_rad'];p[4]=0;hold(p,.2);sample=read(telemetry);assert sample['state']=='enabled'
   assert abs(next(a for a in sample['axes'] if a['id']==index+1)['target_rad']-target)<.01
   assert abs(next(a for a in sample['axes'] if a['id']==index+1)['position_rad']-next(a for a in sample['axes'] if a['id']==index+1)['target_rad'])<.06
   results.append({'joint':name,'delta_rad':end-start})
  report['arm_motion']=results
  if pose_plan:
   # Zero teaching speed probes the native target clamp without driving to a stop.
   pad=neutral.copy();pad[12]=12
   observed=api('robots/heavy/arm-positions')
   for point in pose_plan:
    assert math.isfinite(observed[point['joint']+'_velocity_rad_s'])
   report['planner_bounds']={}
   for stick,key in [(-660,'plan_min_rad'),(660,'plan_max_rad')]:
    for channel in (0,1,4,8):pad[channel]=stick
    hold(pad,.2)
    actual={a['id']:a['target_rad'] for a in read(telemetry)['axes']}
    expected=[a[key] for a in sorted(profile['arms'],key=lambda a:a['index'])[:4]]
    report['planner_bounds'][key]=[actual[i] for i in range(1,5)]
    assert all(abs(actual[i+1]-v)<1e-6 for i,v in enumerate(expected)),(actual,expected)
   pad[7]=660
   for channel,point in zip((0,1,4,8),pose_plan):
    pad[channel]=point['stick']
   report['left_replay']=pose_plan
   deadline=time.monotonic()+15
   stable=0
   while time.monotonic()<deadline:
    hold(pad,.06)
    feedback=read(telemetry)
    physical_state=read(physical)
    axes={a['id']:a for a in feedback['axes']}
    assert feedback['state']=='enabled'
    for point in pose_plan:
     i=point['id'];a=axes[i]
     q=physical_state['joints'][point['joint']]['position_rad']
     assert a['feedback_id']==15+2*i
     point.update(physical_rad=q, encoder_rad=a['encoder_rad'], count=a['encoder_count'],
                  tracking_error_rad=q-point['command_rad'],
                  feedback_error_rad=a['encoder_rad']-point['expected_encoder_rad'],
                  decode_error_rad=a['position_rad']-q)
    ok=all(abs(x['tracking_error_rad'])<.01 and abs(x['decode_error_rad'])<.005
           and abs(x['feedback_error_rad'])<.015 for x in pose_plan)
    stable=stable+1 if ok else 0
    if stable>=4:break
   assert stable>=4,pose_plan
   hold(neutral,.15)
  if '--shoulder-travel' in sys.argv:
   # Exercise the actual operator mapping above the former +70 stop on both arms.
   report['shoulder_travel_deg']={}
   for slot,sign in [(1,1),(5,1)]:
    name=arm_slots[slot]
    assert name.endswith('_shoulder')
    p=neutral.copy();p[12]=slot;p[4]=sign*660
    deadline=time.monotonic()+15
    while sign*axis(slot)['position_rad']<math.radians(85):
     assert time.monotonic()<deadline,(name,axis(slot))
     hold(p,.04)
    hold(neutral,.3)
    actual=read(physical)['joints'][name]['position_rad']
    assert sign*actual>math.radians(80),(name,actual)
    report['shoulder_travel_deg'][name]=math.degrees(actual)
  assert 'gimbal_yaw' not in read(physical)['joints']
  if 'gimbal_pitch' in definition['hardware']['devices']['joints']:
   pitch_before=read(physical)['joints']['gimbal_pitch']['position_rad'];p=neutral.copy();p[1]=-200 if pitch_before>.9 else 200;hold(p,.7);pitch_after=read(physical)['joints']['gimbal_pitch']['position_rad'];report['gimbal_pitch_delta_rad']=pitch_after-pitch_before;assert abs(pitch_after-pitch_before)>.015;hold(neutral,.1)
  position_before=read(physical).get('position_m')
  p=neutral.copy();p[2]=330;hold(p,1.0);report['forward_state']=read(telemetry);report['forward_physical']=read(physical);assert any(abs(read(physical)['joints'][j]['velocity_rad_s'])>.1 for j in ['wheel_fl','wheel_fr','wheel_bl','wheel_br']);position_after=read(physical).get('position_m');hold(neutral,.1)
  if grounded:
   delta=[position_after[k]-position_before[k] for k in range(3)];assert delta[1]>.01,delta;assert abs(delta[0])<.05,delta;report['chassis_forward_m']=delta
   position_before=read(physical)['position_m'];p=neutral.copy();p[3]=330;hold(p,1.0);position_after=read(physical)['position_m'];hold(neutral,.2)
   delta=[position_after[k]-position_before[k] for k in range(3)];assert delta[0]>.01,delta;assert abs(delta[1])<.05,delta;report['chassis_right_m']=delta
  report['wheel_motion']=True
  if definition['hardware'].get('electromagnets'):
   p=neutral.copy();p[9]=3;hold(p,.2)
   sample=read(physical)['electromagnets'];assert all(m['powered'] for m in sample.values()),sample
   assert all(not m['attached'] for m in sample.values()),sample
   report['electromagnets_power_via_lease']=sample
   p[9]=0;hold(p,.15);assert all(not m['powered'] for m in read(physical)['electromagnets'].values())
   p[9]=3;hold(p,.1)
  api(endpoint,{'action':'release','lease':lease});lease=None
  wait(lambda:read(telemetry).get('state')=='no_force',3)
  if definition['hardware'].get('electromagnets'):
   wait(lambda:all(not m['powered'] for m in read(physical)['electromagnets'].values()),3);report['release_magnets_off']=True
  wait(lambda:all(v.get('value')==0 for v in read(physical).get('commands',{}).values()),3)
  lease=api(endpoint,{'action':'claim'})['lease'];sequence=0;hold(neutral,.2);assert read(telemetry)['state']=='no_force'
  if '--browser' in sys.argv:
   api(endpoint,{'action':'release','lease':lease});lease=None
   environment=dict(os.environ,ARENA_HEAVY_TEST_API=f'http://127.0.0.1:{port}',ARENA_HEAVY_TELEMETRY=str(telemetry))
   result=subprocess.run(['node','frontend/tests/browser/simulation/heavy-control-check.mjs'],cwd=REPO,env=environment,capture_output=True,text=True,timeout=180)
   (root/'browser.log').write_text(result.stdout+result.stderr)
   assert result.returncode==0,result.stderr
   report['browser']=read(Path('/tmp/arena-heavy-operator-verification.json'))
  report.update(release_no_force=True,reclaim_does_not_rearm=True,passed=True)
 finally:
  if lease:
   try:api('robots/heavy/remotes/operator',{'action':'release','lease':lease})
   except OSError:pass
  try:operation('scene/stop')
  except Exception as e:report['stop_error']=str(e)
  process.terminate()
  try:process.wait(timeout=15)
  except subprocess.TimeoutExpired:os.killpg(process.pid,signal.SIGKILL);process.wait()
  log.close();save(root/'report.json',report);save(Path('/tmp/arena-heavy-control-latest.json'),report);print(json.dumps(report,indent=2),flush=True)
if __name__=='__main__':
 if '--inspect' in sys.argv:
  for p in Path('/proc').iterdir():
   if not p.name.isdigit():continue
   try:
    args=p.joinpath('cmdline').read_bytes()
    if b'arena-heavy-control-' not in args or b'webots-bin' not in args:continue
    status=p.joinpath('status').read_text();print(p.name,[line for line in status.splitlines()if line.startswith(('Name:','State:','VmRSS:','VmSize:','Threads:'))],p.joinpath('wchan').read_text())
    environment=dict(os.environ)
    # This test-owned Webots has an explicit env_clear launch. Only select its X11 display settings.
    for item in p.joinpath('environ').read_bytes().split(b'\0'):
     if item.startswith((b'DISPLAY=',b'XAUTHORITY=')):
      key,value=item.decode().split('=',1);environment[key]=value
    result=subprocess.run(['xwininfo','-root','-tree'],env=environment,capture_output=True,text=True,timeout=3)
    print(result.stdout[:3500])
    subprocess.run([sys.executable,'-c','from PIL import ImageGrab; ImageGrab.grab(xdisplay=None).save("/tmp/arena-heavy-load-window.png")'],env=environment,check=True,timeout=5)
    if '--backtrace' in sys.argv:
     trace=subprocess.run(['gdb','--batch','-p',p.name,'-ex','set pagination off','-ex','set print frame-arguments none','-ex','thread apply all bt 8','-ex','detach'],capture_output=True,text=True,timeout=15)
     Path('/tmp/arena-heavy-webots-stack.txt').write_text(trace.stdout+trace.stderr)
     print(trace.stdout[-8000:])
   except OSError:pass
 else:main()
