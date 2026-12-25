import {Vector3} from 'three';
import {fk,orientation,type Pose} from './arm-se3';
import {baseOrigin} from './paired-arm';

// Heavy 1.0.6 detachable.json: undo head_offset_m, keep the socket normals.
export const seat=new Vector3(.000080755552,.206321232258,.453112800188);
const socket=(side:number)=>new Vector3(side?.17:-.17,-.0318913589683,.0709395333182);
const mating=Math.atan2(-.9941310138312796,-.10818284216451501);
export function headPose(pair:number[][]):Pose{
 const tips=pair.map(fk);
 const r=tips[0].r.clone().slerp(tips[1].r,.5).multiply(orientation(0,-mating));
 const p=new Vector3();
 tips.forEach((tip,i)=>p.add(tip.p).add(baseOrigin(i)).sub(socket(i).applyQuaternion(r)));
 return {p:p.multiplyScalar(.5),r};
}

export function headGoal(side:number,approach:boolean):Pose{
 const angle=approach?1.8:0;
 const p=socket(side).applyQuaternion(orientation(0,angle)).add(seat).sub(baseOrigin(side));
 if(approach)p.z+=.30;
 // Both noses have the same lateral offset. Keep yaw zero within the 4 mm capture tolerance.
 p.x=-.0023;
 return {p,r:orientation(0,angle+mating)};
}
