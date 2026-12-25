#!/usr/bin/env python3
"""Sweep every physical joint with CAD collisions; no native/CAN/real hardware.

Test-only world expansion makes zero/reset placement writable. Production robot
geometry and poses are never changed by this Supervisor.
"""
import json,os,re,signal,socket,subprocess,tempfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]


def main():
 out=Path(tempfile.mkdtemp(prefix='heavy-joint-audit-'))
 for p in ['worlds','controllers/check']:(out/p).mkdir(parents=True,exist_ok=True)
 source=ROOT/'assets/robots/assembly27/1.0.7/model/Heavy.proto';text=source.read_text()
 for m in list(re.finditer(r'DEF INSTANCE_\d+_VISUAL Pose\s*\{',text))[::-1]:
  end,depth=m.end(),1
  while depth:depth+=(text[end]=='{')-(text[end]=='}');end+=1
  text=text[:m.start()]+text[end:]
 text=text[text.index('] { Pose {')+len('] { '):].rstrip();assert text.endswith('}');text=text[:-1]
 for a,b in [('translation IS translation','translation 0 0 1'),('rotation IS rotation','rotation 0 0 1 0'),('name IS name','name "heavy"'),('controller IS controller','controller "check"'),('controllerArgs IS controllerArgs','controllerArgs []'),('supervisor IS supervisor','supervisor TRUE'),('translation IS headTranslation','translation 5 0 1'),('rotation IS headRotation','rotation 0 0 1 0'),('physics Physics { density -1 mass 20 }','physics NULL')]:text=text.replace(a,b)
 limits=json.loads((source.parent.parent/'detachable.json').read_text())['travel_rad']
 (out/'limits.json').write_text(json.dumps(limits))
 text=re.sub(r'url \[ "([^"]+)" \]',lambda m:'url [ '+json.dumps(str(source.parent/m[1]))+' ]',text)
 (out/'worlds/check.wbt').write_text('#VRML_SIM R2025a utf8\nWorldInfo { gravity 0 basicTimeStep 4 coordinateSystem "ENU" }\nViewpoint { position 1 -2 2 }\n'+text)
 (out/'controllers/check/check.py').write_text('''from controller import Supervisor, Motor
import json,math
from pathlib import Path
s=Supervisor();root=s.getSelf();motors={};sensors={}
for i in range(s.getNumberOfDevices()):
 d=s.getDeviceByIndex(i)
 if isinstance(d,Motor):
  motors[d.getName()]=d;d.setPosition(0);d.setVelocity(2)
  sensor=s.getDevice(d.getName()+'_sensor');sensor.enable(4);sensors[d.getName()]=sensor
report={'axes':{},'zero_pose':{}}
def steps(n):
 for _ in range(n):assert s.step(4)!=-1
def save():
 (Path(__file__).resolve().parents[2]/'report.json').write_text(json.dumps(report,indent=2))
steps(80);report['zero_pose']={n:d.getValue()for n,d in sensors.items()};save()
limits=json.loads((Path(__file__).resolve().parents[2]/'limits.json').read_text())
assert len(motors)==12 and max(map(abs,report['zero_pose'].values()))<.001
for name,motor in motors.items():
 link=s.getFromDef(name.upper()+'_LINK')
 pivot=link.getPosition()
 samples=[]
 if name.endswith('_shoulder'):
  elbow=s.getFromDef(name.replace('_shoulder','_elbow').upper()+'_LINK')
  assert elbow.getPosition()[1]<pivot[1]-.28
  motor.setPosition(math.pi/2);steps(340)
  lift=elbow.getPosition()[2]-pivot[2]
  assert lift>.285,(name,lift)
  report.setdefault('shoulder_lift_m',{})[name]=lift
  motor.setPosition(0);steps(340)
 for angle in limits.get(name,[-2*math.pi-.2,2*math.pi+.2]):
  target=angle+math.copysign(.08,angle or -1) if name in limits else angle
  motor.setPosition(target);steps(int(abs(angle)/.008)+130)
  value=sensors[name].getValue()
  c=math.cos(angle);sn=math.sin(angle)
  if name.endswith('_base'):
   expected=[c,-sn,0,sn,c,0,0,0,1]
  else:
   if name.endswith(('_shoulder','_wrist')):sn=-sn
   expected=[1,0,0,0,c,-sn,0,sn,c]
  rotation_error=max(abs(x-y) for x,y in zip(link.getOrientation(),expected))
  pivot_drift=math.dist(pivot,link.getPosition())
  samples.append({'command':target,'expected':angle,'actual':value,'rotation_matrix_error':rotation_error,'pivot_drift_m':pivot_drift})
  report['axes'][name]=samples;save()
  assert pivot_drift<.001 and rotation_error<.015 and abs(value-angle)<.015,(name,angle,value)
  motor.setPosition(0);steps(int(abs(angle)/.008)+130)
  assert abs(sensors[name].getValue())<.015
report['finished']=True;save();s.simulationQuit(0)
''')
 with socket.socket()as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
 with (out/'webots.log').open('w')as log:
  process=subprocess.Popen(['xvfb-run','-a','/usr/local/webots/webots','--batch','--mode=fast','--no-rendering','--stdout','--stderr','--port='+str(port),str(out/'worlds/check.wbt')],stdout=log,stderr=log,start_new_session=True)
  try:process.wait(timeout=240)
  finally:
   if process.poll()is None:os.killpg(process.pid,signal.SIGTERM);process.wait(timeout=5)
 report=json.loads((out/'report.json').read_text())
 assert report.get('finished') and len(report['axes'])==12,out
 print(json.dumps({'directory':str(out),'report':report},indent=2))


if __name__=='__main__':main()
