import {encoderJoints,encoderTargets,encoderVelocity} from './heavy-limits';
import {teachingTarget} from './arm-se3';

export type MotionLimits={speed:number;acceleration:number};
export const teachingDefaults={speed:.1,acceleration:.4,maxSpeed:2,minAcceleration:.1,maxAcceleration:1.2};

// Mirror motor3.ArmTrajectory in encoder coordinates. Keep unwrapped angles
// throughout; only the final operator command is quantized to stick units.
export class LeftTrajectory {
 private readonly axes;
 private readonly scale=encoderVelocity([1,1,1,1]).map(Math.abs);
 private time:number;
 doneAt:number|null=null;
 q:number[];
 constructor(start:number[],now:number){
  this.time=now;
  this.q=start.slice();
  this.axes=encoderTargets(start).map(p=>({p,v:0,a:.4,first:p,second:p}));
 }
 advance(end:number[],now:number,settings:MotionLimits,gain:number){
  const goal=encoderTargets(teachingTarget(end,0));
  // The receiver caps joint speed at 2 rad/s before belt conversion.
  while(this.time+5<=now){
   this.time+=5;
   const dt=.005, alpha=-Math.expm1(-dt/.045);
   this.axes.forEach((axis,i)=>{
    const delta=goal[i]-axis.p, rate=axis.v;
    let a=settings.acceleration;
    const braking=a<axis.a&&rate!==0&&(rate*delta<=0||Math.abs(delta)<rate*rate/(2*a)+Math.abs(rate)*dt);
    if(braking)a=axis.a;
    axis.a=a;
    const dv=a*dt,distance=Math.abs(delta);
    const brake=2*a*distance/(Math.sqrt(dv*dv+2*a*distance)+dv);
    const speed=Math.min(settings.speed,2*this.scale[i])*gain;
    const wanted=braking?0:Math.sign(delta)*Math.min(speed,brake);
    axis.v+=Math.max(-dv,Math.min(dv,wanted-rate));
    axis.p+=axis.v*dt;
    axis.first+=alpha*(axis.p-axis.first);
    axis.second+=alpha*(axis.first-axis.second);
   });
  }
  this.q=encoderJoints(this.axes.map(a=>a.second));
  if(this.axes.every((a,i)=>Math.abs(goal[i]-a.second)<.0001&&Math.abs(a.v)<.001)){
   this.doneAt??=now;
  }else this.doneAt=null;
  return this.q;
 }
}
