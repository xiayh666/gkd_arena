import {Quaternion, Vector3} from 'three';
import {armPoints} from './heavy-arm-drag';

export const rad=Math.PI/180;
import {limits} from './heavy-limits';
export {limits};
export const speed=.5;
export function bound(q:number[],side:number,both=false){
 const ranges=limits(side),other=limits(1-side);
 return q.map((x,i)=>Math.max(Math.max(ranges[i][0],both?other[i][0]:-Infinity),
   Math.min(x,ranges[i][1],both?other[i][1]:Infinity)));
}
// Left-arm planning and clearance checks use the exact operator channel lattice.
export function teachingTarget(q:number[],side:number){
 const angles=bound(q,side);
 return side===0?angles.map(x=>Math.round(x*660/Math.PI)*(Math.PI/660)):angles;
}
export type Pose={p:Vector3;r:Quaternion};
// Heavy 1.0.6 detachable.json, left connector outward normal in the YZ plane.
const magnetTilt=Math.atan2(.020568787278750715,.9997884401161486);
export const pitch=(q:number[])=>q[2]-q[1]-q[3]+magnetTilt;

export function referenceAngle(index:number,first:number,second=0){
 const angle=index===2?(first+second)*rad:index===3?(first-second)*rad+magnetTilt:first*rad;
 return Math.atan2(Math.sin(angle),Math.cos(angle));
}
export function orientation(yaw:number,angle:number){
 return new Quaternion().setFromAxisAngle(new Vector3(0,0,1),yaw)
   .multiply(new Quaternion().setFromAxisAngle(new Vector3(1,0,0),angle));
}
// Coordinates relative to the belt output, with the tool origin at the magnet nose.
export function fk(q:number[]):Pose{
 const [y,z]=armPoints(q)[3];
 return {p:new Vector3(-.0023,y+.00000538,z+.10215).applyAxisAngle(new Vector3(0,0,1),q[0]),
  r:orientation(q[0],pitch(q))};
}
// log(T_current^-1 T_goal) = (J_l(omega)^-1 t, omega).
export function bodyLog(a:Pose,b:Pose){
 const inv=a.r.clone().invert(),t=b.p.clone().sub(a.p).applyQuaternion(inv);
 const r=inv.multiply(b.r).normalize();
 const v=new Vector3(r.x,r.y,r.z);
 const theta=2*Math.atan2(v.length(),Math.abs(r.w));
 const w=v.normalize().multiplyScalar(r.w<0?-theta:theta);
 const k=theta<1e-4?1/12+theta*theta/720:(1-.5*theta/Math.tan(theta/2))/(theta*theta);
 const cross=w.clone().cross(t);
 return [...t.addScaledVector(cross,-.5).addScaledVector(w.clone().cross(cross),k).toArray(),...w.toArray()];
}
const dot=(a:number[],b:number[])=>a.reduce((s,v,i)=>s+v*b[i],0);
export function errorAt(q:number[],goal:Pose){
 const a=fk(q);
 return {mm:a.p.distanceTo(goal.p)*1000,degrees:a.r.angleTo(goal.r)/rad};
}
// Sequential box-constrained least squares. Solve each convex local subproblem
// by coordinate minimization, then accept only a decrease in nonlinear cost.
export function solvePose(start:number[],goal:Pose,side:number,both=false,rotationWeight=.075){
 const ranges=limits(side),other=limits(1-side);
 return solvePoseWithin(start,goal,both?ranges.map(([lo,hi],i)=>[
  Math.max(lo,other[i][0]),Math.min(hi,other[i][1])
 ]):ranges,rotationWeight);
}

// A dedicated terminal supplies its own immutable joint box. The numerical
// loop must not borrow (or mutate) calibration from a different session.
export function solvePoseWithin(start:number[],goal:Pose,ranges:readonly (readonly number[])[],rotationWeight=.075){
 const clip=(q:number[])=>q.map((x,i)=>Math.max(ranges[i][0],Math.min(x,ranges[i][1])));
 const initial=clip(start);
 const residual=(q:number[])=>[
  ...bodyLog(fk(q),goal).map((v,i)=>i<3?v:v*rotationWeight),
  ...q.map((x,i)=>(x-initial[i])*.003)];
 const cost=(q:number[])=>{const e=residual(q);return dot(e,e);};
 function refine(seed:number[]){
  let q=clip(seed);
  for(let k=0;k<48;k++){
   const e=residual(q),value=dot(e,e);
   if(value<1e-12)break;
   const jac=q.map((_,i)=>{
    const next=q.slice();next[i]+=1e-6;
    return residual(next).map((x,j)=>(x-e[j])/1e-6);
   });
   const delta=[0,0,0,0],linear=e.slice();
   const lo=clip(q.map(x=>x-.18)),hi=clip(q.map(x=>x+.18));
   for(let pass=0;pass<24;pass++){
    let change=0;
    for(let i=0;i<4;i++){
     const col=jac[i],damping=.00001;
     const step=-(dot(col,linear)+damping*delta[i])/(dot(col,col)+damping);
     const d=Math.max(lo[i]-q[i],Math.min(hi[i]-q[i],delta[i]+step))-delta[i];
     delta[i]+=d;
     change=Math.max(change,Math.abs(d));
     for(let j=0;j<linear.length;j++)linear[j]+=d*col[j];
    }
    if(change<1e-7)break;
   }
   let accepted=false;
   for(let scale=1;scale>=1/64;scale/=2){
    const next=q.map((x,i)=>x+delta[i]*scale);
    if(cost(next)<value-1e-13){q=next;accepted=true;break;}
   }
   if(!accepted)break;
  }
  return q;
 }
 let q=refine(initial);
 if(cost(q)>.00005){
  for(const seed of [[initial[0],1.5,1.5,0],[initial[0],.3,2.5,-1],[initial[0],2.6,.5,-.5]]){
   const alt=refine(seed);
   if(cost(alt)<cost(q))q=alt;
  }
 }
 return {q,...errorAt(q,goal),cost:cost(q)};
}
// Cubic time scaling has peak derivative 1.5. All joints arrive together.
export function interpolate(start:number[],end:number[],seconds:number,gain:number){
 const duration=Math.max(.2,...end.map((x,i)=>1.5*Math.abs(x-start[i])/(speed*gain)));
 const t=Math.min(1,Math.max(0,seconds/duration)),s=t*t*(3-2*t);
 return {q:start.map((x,i)=>x+s*(end[i]-x)),done:t>=1};
}
