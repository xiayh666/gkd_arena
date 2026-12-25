#!/usr/bin/env python3
"""Isolated Webots magnetic constraint test, no CAN or real devices.

--compare runs the local controller in process with simulated DM quantization.
--native runs the velocity loop without test load cells.

The Supervisor places the loose head only as fixture setup. Production docking
uses Connector constraints and never teleports the head to the arm.
"""
import json
import os
from pathlib import Path
import re
import signal
import socket
import sys
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def main(balance=None, gauges=False):
    directory=Path(tempfile.mkdtemp(prefix='heavy-magnets-'))
    print(directory,flush=True)
    for path in ['protos','worlds','controllers/check']:(directory/path).mkdir(parents=True,exist_ok=True)
    subprocess.run([ROOT/'frontend/node_modules/.bin/esbuild',ROOT/'tools/robots/paired_fixture.ts',
                    '--platform=node','--bundle','--outfile='+str(directory/'pair.cjs')],check=True)
    (directory/'pair.json').write_bytes(subprocess.check_output(['node',directory/'pair.cjs']+(['--approach'] if '--approach' in sys.argv else [])))
    text=(ROOT/'assets/robots/assembly27/1.0.7/model/Heavy.proto').read_text()
    for match in list(re.finditer(r'DEF INSTANCE_\d+_VISUAL Pose\s*\{',text))[::-1]:
        end,depth=match.end(),1
        while depth:
            depth+=(text[end]=='{')-(text[end]=='}');end+=1
        text=text[:match.start()]+text[end:]
    text=re.sub(r'url \[ "([^"]+)" \]',lambda m:'url [ '+json.dumps(str(ROOT/'assets/robots/assembly27/1.0.7/model'/m[1]))+' ]',text)
    if balance is not None:
        subprocess.run(['c++','-std=c++23','-O2','-shared','-fPIC','-Icontrollers/heavy/include',
                        '-Icontrollers/heavy/vendor/roboctrl','controllers/heavy/tests/pair_bridge.cpp',
                        '-o',directory/'pair.so'],cwd=ROOT,check=True)
        axes=sorted(json.loads((ROOT/'configs/heavy/real2sim.json').read_text())['arms'],key=lambda a:a['index'])
        profile=json.loads((ROOT/'configs/heavy/real2sim.json').read_text())
        (directory/'mode.json').write_text(json.dumps([balance,axes,profile['arm_torque_limits']]))
    if gauges:
        (directory/'gauges').touch()
        # Test-only wrist dynamometers: no collision geometry or remote forces.
        text=re.sub(r'DEF (LEFT|RIGHT)_MAGNET_ACTIVE Connector \{[^}]*\}',
            lambda m:'TouchSensor { name "'+m[1]+'_force" type "force-3d" lookupTable [] children [ '+m[0]+
            ' ] physics Physics { density -1 mass 0.2 centerOfMass [0 0 0] inertiaMatrix [0.002 0.002 0.002 0 0 0] } }',text)
    text=text.replace('physics Physics { density -1 mass 20 }','physics NULL')
    (directory/'protos/Heavy.proto').write_text(text)
    (directory/'worlds/check.wbt').write_text('''#VRML_SIM R2025a utf8
EXTERNPROTO "../protos/Heavy.proto"
WorldInfo { basicTimeStep 4 coordinateSystem "ENU" }
Viewpoint { position 1 -2 1 }
Solid { translation 0 0 -.02 boundingObject Box { size 10 10 .04 } }
DEF ROBOT Heavy { translation 0 0 .03 controller "check" supervisor TRUE }
''')
    sockets=json.loads((ROOT/'assets/robots/assembly27/1.0.7/detachable.json').read_text())['connectors']
    (directory/'sockets.json').write_text(json.dumps(sockets))
    (directory/'controllers/check/check.py').write_text('''from controller import Supervisor, Motor
from pathlib import Path
import json,math
s=Supervisor();root=s.getFromDef('ROBOT');head=root.getFromProtoDef('DETACHED_HEAD')
for i in range(s.getNumberOfDevices()):
 d=s.getDeviceByIndex(i)
 if isinstance(d,Motor):d.setPosition(0)
def steps(n):
 for _ in range(n):assert s.step(4)!=-1
def distance(a,b):return math.sqrt(sum((x-y)**2 for x,y in zip(a,b)))
sockets=json.loads((Path(__file__).resolve().parents[2]/'sockets.json').read_text())
results={}
home=root.getField('headTranslation').getSFVec3f()
def park():
 root.getField('headTranslation').setSFVec3f(home)
 root.getField('headRotation').setSFRotation([1,0,0,0])
 head.resetPhysics()
park()
for side in ['left','right']:
 m=s.getDevice('arm_'+side+'_magnet');m.enablePresence(4)
 active=root.getFromProtoDef(side.upper()+'_MAGNET_ACTIVE');mate=root.getFromProtoDef(side.upper()+'_MAGNET_MATE')
 steps(100);assert m.getPresence()==0
 m.lock();steps(50);assert distance(active.getPosition(),mate.getPosition())>.25;assert m.getPresence()==0
 m.unlock()
 def place(offset):
  park()
  # Rotate the socket axis (local Y of the guide) against the wrist nose.
  normal=sockets[side]['normal'];cone=sockets[side]['socket_normal']
  angle=math.atan2(-normal[2],-normal[1])-math.atan2(cone[2],cone[1])
  root.getField('headRotation').setSFRotation([1,0,0,angle+offset])
  steps(1)
  p=root.getField('headTranslation').getSFVec3f();a=active.getPosition();b=mate.getPosition()
  root.getField('headTranslation').setSFVec3f([p[i]+a[i]-b[i] for i in range(3)])
  head.resetPhysics();steps(1)
 place(.25)
 assert m.getPresence()==0,'misaligned orientation accepted'
 place(0)
 off0=head.getPosition();steps(50);offdrop=off0[2]-head.getPosition()[2]
 assert distance(active.getPosition(),mate.getPosition())>.005
 place(0)
 assert m.getPresence()==1,{'side':side,'active':active.getPosition(),'mate':mate.getPosition()}
 m.lock();steps(30)
 before=head.getPosition();s.getDevice('arm_'+side+'_wrist').setPosition(.12);steps(180)
 a=active.getPosition();b=mate.getPosition();error=distance(a,b);moved=distance(before,head.getPosition())
 assert error<.005,{'error':error,'side':side};assert moved>.005,moved
 attached=head.getPosition();m.unlock();steps(80);drop=attached[2]-head.getPosition()[2];assert distance(active.getPosition(),mate.getPosition())>.005,drop
 results[side]={'no_remote_capture':True,'wrong_orientation_rejected':True,'power_off_drop_m':offdrop,'wrist_head_motion_m':moved,'attached_interface_error_m':error,'release_drop_m':drop}
 park();s.getDevice('arm_'+side+'_wrist').setPosition(0);steps(100)
fixture=json.loads((Path(__file__).resolve().parents[2]/'pair.json').read_text())
sides=['left','right']
directory=Path(__file__).resolve().parents[2]
native=(directory/'mode.json').exists()
instrumented=(directory/'gauges').exists()
gauges=[s.getDevice(side.upper()+'_force') for side in sides] if instrumented else []
axes=[s.getDevice('arm_'+side+'_'+name) for side in sides for name in ['base','shoulder','elbow','wrist']]
for i,a in enumerate(axes):
 if native and i%4:a.enableTorqueFeedback(4)
 a.getPositionSensor().enable(4)
for g in gauges:g.enable(4)
def drive(pair):
 for side,q in zip(sides,pair):
  for name,v in zip(['base','shoulder','elbow','wrist'],q):
   s.getDevice('arm_'+side+'_'+name).setPosition(v)
drive(fixture['frames'][0]);steps(600)
magnets=[s.getDevice('arm_'+side+'_magnet') for side in sides]
interfaces=[[root.getFromProtoDef(side.upper()+'_MAGNET_'+key) for key in ['ACTIVE','MATE']] for side in sides]
def gaps():return [distance(a.getPosition(),b.getPosition()) for a,b in interfaces]
# Place the test load once at the mean socket offset. After this the head
# is unconstrained except for Webots physics and the two magnetic interfaces.
place(fixture['pitch'])
p=root.getField('headTranslation').getSFVec3f()
root.getField('headTranslation').setSFVec3f([p[i]+sum(a.getPosition()[i]-b.getPosition()[i] for a,b in interfaces)/2 for i in range(3)])
head.resetPhysics();steps(1)
assert all(m.getPresence() for m in magnets),gaps()
for motor in magnets:motor.lock()
steps(40)
start=head.getPosition();peak=0
if native:
 import ctypes as ct
 balance,params,tmax=json.loads((directory/'mode.json').read_text())
 bounds=[v for a in params for v in (a['plan_min_rad'],a['plan_max_rad'])]
 def quant(v,span,n):
  return (2*max(0,min(n,math.floor((v/span+1)*n/2+.5)))/n-1)*span
 step_pair=ct.CDLL(str(directory/'pair.so')).step_pair
 step_pair.restype=None
 def doubles(values):return (ct.c_double*len(values))(*values)
 out=doubles([0.]*11);samples=[]
 for a in axes:a.setPosition(float('inf'));a.setVelocity(0)
 for tick in range((len(fixture['pads'])+50)*5):
  pad=fixture['pads'][min(tick//5,len(fixture['pads'])-1)]
  q=[a.getPositionSensor().getValue() for a in axes]
  tau=[a.getTorqueFeedback() if i%4 else 0 for i,a in enumerate(axes)]
  measured=[];torques=[]
  for i,a in enumerate(params):
   scale,offset=a['encoder_scale'],a['encoder_offset_rad']
   measured.append((quant(q[i]*scale+offset,a.get('position_range_rad',12.5),65535)-offset)/scale)
   torques.append(quant(tau[i]/scale,tmax[i],4095)*scale)
  step_pair((ct.c_int*13)(*pad),doubles(measured),doubles(torques),out,doubles(bounds),tick,int(balance))
  assert out[10],(q,tau)
  for i,a in enumerate(axes):a.setVelocity(out[i])
  steps(1);peak=max(peak,*gaps())
  assert all(m.isLocked() and m.getPresence() for m in magnets),gaps()
  forces=[]
  for i,g in enumerate(gauges):
   v=g.getValues();pitch=q[4*i+2]-q[4*i+1]-q[4*i+3]
   # Force on the payload in world Z, excluding the 200 g sensor weight.
   forces.append(-v[1]*math.sin(pitch)-v[2]*math.cos(pitch)-.2*9.81)
  if instrumented:samples.append([*forces,out[8],out[9],*gaps()])
 if instrumented:
  (directory/'samples.json').write_text(json.dumps(samples))
  def rms(values):return math.sqrt(sum(v*v for v in values)/len(values))
  results['loads']=dict(balance=balance,rms_delta_n=rms([v[0]-v[1] for v in samples]),
    mean_n=[sum(v[i] for v in samples)/len(samples) for i in range(2)],
    peak_delta_n=max(abs(v[0]-v[1]) for v in samples))
else:
 for pair in fixture['frames']+[fixture['frames'][-1]]*30:
  drive(pair);steps(5)
  peak=max(peak,*gaps())
  assert all(m.isLocked() and m.getPresence() for m in magnets),gaps()
lift=head.getPosition()[2]-start[2]
if fixture['approach']:
 p=head.getPosition();r=head.getOrientation()
 err=distance(p,[.000080755552,.206321232258,.753112800188+.03])
 angle=math.acos(max(-1,min(1,(r[0]+math.cos(1.8)*(r[4]+r[8])+math.sin(1.8)*(r[7]-r[5])-1)/2)))
 results['approach']=dict(position_m=p,error_m=err,angle_rad=angle)
 assert err<.006 and angle<.025 and peak<.005,(p,err,angle,peak)
else:assert abs(lift-.035)<.005 and peak<.005,(lift,peak)
results['pair']=dict(lift_m=lift,max_gap_m=peak,frames=len(fixture['frames']))
results['passed']=True
(Path(__file__).resolve().parents[2]/'report.json').write_text(json.dumps(results,indent=2));s.simulationQuit(0)
''')
    with socket.socket()as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    with (directory/'webots.log').open('w')as log:
        process=subprocess.Popen(['xvfb-run','-a','/usr/local/webots/webots','--batch','--mode=fast','--no-rendering','--stdout','--stderr','--port='+str(port),str(directory/'worlds/check.wbt')],stdout=log,stderr=log,start_new_session=True)
        try:
            import time
            for _ in range(600):
                if process.poll() is not None or 'Traceback' in (directory/'webots.log').read_text():break
                time.sleep(.1)
        finally:
            if process.poll()is None:os.killpg(process.pid,signal.SIGTERM);process.wait(timeout=5)
    if not (directory/'report.json').exists():
        raise RuntimeError((directory/'webots.log').read_text()[-1400:])
    report=json.loads((directory/'report.json').read_text())
    assert report['passed']
    print(json.dumps({'directory':str(directory),**report},indent=2))
    return report


if __name__=='__main__':
    if '--compare' in sys.argv:
        before=main(False,True)['loads']
        after=main(True,True)['loads']
        assert after['rms_delta_n'] < before['rms_delta_n']
        assert after['peak_delta_n'] < before['peak_delta_n']
        assert all(abs(force-1.5*9.81/2)<1 for force in after['mean_n'])
        main(True)
    elif '--native' in sys.argv:
        main(True)
    else:main()
