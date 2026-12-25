import {Vector3} from 'three';
import {fk,limits,rad,bodyLog,errorAt,type Pose} from './arm-se3';

// Both belt outputs in the chassis frame, including their 3 mm height difference.
export const baseOrigin=(side:number)=>new Vector3(side?.17:-.17,.0400010024453,side?.324973187223:.327973187223);
const unit=Math.PI/660;

export function grasp(q:number[][]):Pose{
 const [left,right]=q.map(fk);
 const inv=left.r.clone().invert();
 return {p:right.p.add(baseOrigin(1)).sub(left.p.add(baseOrigin(0))).applyQuaternion(inv),
  r:inv.multiply(right.r)};
}

export function closure(q:number[][],lock:Pose){
 const value=grasp(q);
 return {mm:1000*value.p.distanceTo(lock.p),degrees:value.r.angleTo(lock.r)/rad};
}

function otherGoal(reference:Pose,side:number,lock:Pose):Pose{
 const r=reference.r.clone().multiply(side?lock.r.clone().invert():lock.r);
 const delta=lock.p.clone().applyQuaternion(side?r:reference.r);
 return {p:reference.p.clone().add(baseOrigin(side)).addScaledVector(delta,side?-1:1).sub(baseOrigin(1-side)),r};
}

// One box-constrained damped least-squares step on the stacked 18x8
// Jacobian. Both arms contribute to every relative-pose residual.
function coupledIK(seed:number[][],targets:Pose[],lock:Pose){
 const bounds=[...limits(0),...limits(1)];
 const split=(q:number[])=>[q.slice(0,4),q.slice(4)];
 const weighted=(a:Pose,b:Pose)=>bodyLog(a,b).map((v,i)=>i<3?v:.15*v);
 const residual=(x:number[])=>{
  const q=split(x);
  return [...weighted(fk(q[0]),targets[0]),...weighted(fk(q[1]),targets[1]),
   ...weighted(grasp(q),lock).map(x=>3*x)];
 };
 const dot=(a:number[],b:number[])=>a.reduce((sum,x,i)=>sum+x*b[i],0);
 let x=seed.flat().map((v,i)=>Math.max(bounds[i][0],Math.min(bounds[i][1],v)));
 for(let k=0;k<16;k++){
  const e=residual(x),cost=dot(e,e);
  if(cost<1e-12)break;
  const J=x.map((_,j)=>{
   const y=x.slice();y[j]+=1e-6;
   return residual(y).map((v,i)=>(v-e[i])*1e6);
  });
  // Solve the regularized normal equations, then project to both joint boxes.
  const rows=J.map((a,i)=>[...J.map((b,j)=>dot(a,b)+(i===j?1e-5:0)),-dot(a,e)]);
  for(let j=0;j<8;j++){
   const pivot=rows[j][j];
   for(let h=j;h<=8;h++)rows[j][h]/=pivot;
   for(let i=0;i<8;i++)if(i!==j){
    const factor=rows[i][j];
    for(let h=j;h<=8;h++)rows[i][h]-=factor*rows[j][h];
   }
  }
  let accepted=false;
  for(let scale=1;scale>=1/64;scale/=2){
   const y=x.map((v,i)=>Math.max(bounds[i][0],Math.min(bounds[i][1],v+rows[i][8]*scale)));
   const next=residual(y);
   if(dot(next,next)<cost-1e-14){x=y;accepted=true;break;}
  }
  if(!accepted)break;
 }
 return split(x);
}

// Round inward before validating the actual two commands, including the
// provisional right arm whose model endpoints are not integral stick units.
function quantize(q:number[],side:number){
 return limits(side).map(([lo,hi],i)=>unit*Math.max(Math.ceil(lo/unit-1e-9),
  Math.min(Math.floor(hi/unit+1e-9),Math.round(q[i]/unit))));
}

export type PairPath={points:number[][][];duration:number;lock:Pose};
export function pairedPlan(start:number[][],side:number,goal:Pose,lock:Pose,gain=1):PairPath{
 const origin=fk(start[side]);
 const count=Math.max(4,Math.ceil(origin.p.distanceTo(goal.p)/.003),Math.ceil(origin.r.angleTo(goal.r)/.015));
 if(count>250)throw Error('双臂目标过远，请分段移动');
 const points:number[][][]=[];
 let seed=start;
 let duration=.4;
 for(let k=0;k<=count;k++){
  const t=k/count;
  const reference={p:origin.p.clone().lerp(goal.p,t),r:origin.r.clone().slerp(goal.r,t)};
  const other=otherGoal(reference,side,lock);
  const targets=side?[other,reference]:[reference,other];
  const next=coupledIK(seed,targets,lock);
  next.forEach((q,i)=>{
   const result=errorAt(q,targets[i]);
   if(result.mm>1.5||result.degrees>.6)throw Error((i?'右':'左')+'臂无法保持吸附姿态，请缩小位移或改变方向');
  });
  const exact=closure(next,lock);
  if(exact.mm>.5||exact.degrees>.2)throw Error('目标与双臂闭链约束冲突');
  const sent=next.map(quantize);
  const e=closure(sent,lock);
  if(e.mm>4||e.degrees>1)throw Error('双臂相对位姿误差过大，请调整目标');
  next.forEach((q,i)=>q.forEach((v,j)=>{
   const step=Math.abs(v-seed[i][j]);
   if(step>.08)throw Error('双臂路径不连续，请调整目标');
   // Smoothstep peak derivative 1.5. One time law for all eight joints.
   if(k)duration=Math.max(duration,1.5*count*step/(.25*gain),Math.sqrt(6*count*step/.4));
  }));
  points.push(sent);
  seed=next;
 }
 const path={points,duration,lock};
 // Verify the actual quantized trajectory, including between IK waypoints.
 for(let ms=0;ms<=duration*1000;ms+=10){
  const e=closure(pairAt(path,ms/1000),lock);
  if(e.mm>5||e.degrees>1.2)throw Error('量化后双臂偏差过大');
 }
 return path;
}

export function pairAt(path:PairPath,seconds:number){
 const t=Math.min(1,Math.max(0,seconds/path.duration));
 const x=t*t*(3-2*t)*(path.points.length-1);
 const i=Math.floor(x),a=path.points[i],b=path.points[i+1]??a;
 return a.map((q,s)=>quantize(q.map((v,j)=>v+(b[s][j]-v)*(x-i)),s));
}

// Operator pad v2. Leave chassis, switches, magnet mask and unlock untouched.
// Five bounded joint counts fit exactly in a 46-bit mixed-radix integer.
export function pairedFrame(q:number[][],pad:number[]){
 const counts=q.flat().map(v=>Math.round(v/unit));
 const lower=[-450,-200,0,0,-450],width=[600,400,661,610,600];
 let word=0;
 for(let i=0;i<5;i++){
  const digit=counts[3+i]-lower[i];
  if(!Number.isInteger(digit)||digit<0||digit>=width[i])throw Error('双臂指令超出通道范围');
  word=word*width[i]+digit;
 }
 [pad[0],pad[1],pad[4]]=counts;
 pad[2]=pad[3]=pad[11]=0;
 pad[7]=(word<<16)>>16;
 pad[8]=word>>16;
 pad[10]=1;
 pad[12]=0xc000+Math.floor(word/2**32);
}
