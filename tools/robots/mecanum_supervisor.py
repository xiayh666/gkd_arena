from controller import Supervisor,Motor
import json,math
from pathlib import Path
s=Supervisor();body=s.getSelf();motors=[]
for i in range(s.getNumberOfDevices()):
 d=s.getDeviceByIndex(i)
 if isinstance(d,Motor):d.setPosition(0)
wheels=[s.getDevice("wheel_"+p) for p in ["fl","fr","bl","br"]]
for m in wheels:m.setPosition(float("inf"));m.setVelocity(0)
def steps(n):
 for _ in range(n):s.step(4)
def reset():
 for m in wheels:m.setVelocity(0)
 body.getField("rotation").setSFRotation([0,0,1,0]);body.getField("translation").setSFVec3f([0,0,.03]);s.simulationResetPhysics();steps(500)
results={}
for name,speeds in [("forward",[-4,-4,-4,-4]),("right",[-4,4,4,-4]),("rotate_ccw",[4,-4,4,-4])]:
 reset();start=body.getPosition();orientation=body.getOrientation();yaw0=math.atan2(orientation[3],orientation[0])
 for m,v in zip(wheels,speeds):m.setVelocity(v)
 steps(500);end=body.getPosition();o=body.getOrientation();delta=[end[i]-start[i]for i in range(3)];yaw=math.remainder(math.atan2(o[3],o[0])-yaw0,2*math.pi)
 results[name]={"translation_m":delta,"yaw_rad":yaw};print(name,results[name],flush=True)
 for m in wheels:m.setVelocity(0)
assert results["forward"]["translation_m"][1]>.04,results
assert abs(results["forward"]["translation_m"][0])<.06,results
assert results["right"]["translation_m"][0]>.04,results
assert abs(results["right"]["translation_m"][1])<.06,results
assert results["rotate_ccw"]["yaw_rad"]>.1,results
results["passed"]=True
open(Path(__file__).resolve().parents[2]/"report.json","w").write(json.dumps(results,indent=2));s.simulationQuit(0)
