import {expect,test} from 'vitest';
import {encoderTargets} from "@/teaching/heavy-limits";
import {referenceAngle,pitch,teachingTarget,bodyLog,bound,errorAt,fk,interpolate,limits,rad,solvePose} from '@/teaching/arm-se3';
test('body logarithm at identity and pi remains finite',()=>{
 const t=fk([0,0,0,0]);
 expect(Math.hypot(...bodyLog(t,t))).toBeLessThan(1e-10);
 expect(Math.hypot(...bodyLog(t,fk([0,Math.PI,0,0])).slice(3))).toBeCloseTo(Math.PI);
});
test('tracks reachable targets from a folded pose and respects joint boxes',()=>{
 for(const goal of [[.25,.8,1,-.35],[-.35,1.2,1.6,-.3],[.1,.3,.5,.2]]){
  const result=solvePose([0,0,0,0],fk(goal),0);
  expect(result.mm).toBeLessThan(2);
  expect(result.degrees).toBeLessThan(1);
 }
 const far=fk([0,0,0,0]);far.p.z=4;
 const r=solvePose([0,0,0,0],far,0,true);
 expect(r.q).toEqual(bound(r.q,1,true));
 expect(r.mm).toBeGreaterThan(3000);
 expect(r.mm).toBeLessThan(errorAt([0,0,0,0],far).mm);
 expect(limits(0)[1][0]).toBeCloseTo(5*Math.PI/660,8);
 expect(limits(1)[1][0]).toBe(0);
});
test('joint path matches speed cap',()=>{
 const a=[0,0,0,0],b=[.4,150*rad,1,-1];
 let last=a;
 for(let i=0;i<900;i++){
  const {q}=interpolate(a,b,i*.02,.5);
  expect(Math.max(...q.map((v,j)=>Math.abs(v-last[j])))).toBeLessThanOrEqual(.005001);
  last=q;
 }
 expect(last).toEqual(b);
});

test('left teaching commands respect measured encoder guards after stick rounding',()=>{
 const lo=teachingTarget([-5,-5,-5,-5],0),hi=teachingTarget([5,5,5,5],0);
 const low=encoderTargets(lo),high=encoderTargets(hi);
 expect(high.map((v,i)=>Math.sign(v-low[i]))).toEqual([-1,1,-1,-1]);
 const guards=[[-.234253,.077086],[-3.031332,.026306],[-7.904964,-3.098317],[-7.282703,-3.106585]];
 for(const q of [lo,hi]){
  expect(teachingTarget(q,0)).toEqual(q);
  encoderTargets(q).forEach((v,i)=>{
   expect(v).toBeGreaterThanOrEqual(guards[i][0]);
   expect(v).toBeLessThanOrEqual(guards[i][1]);
  });
 }
});

test('tube and outward-normal readings recover elbow and wrist independently',()=>{
 for(const q of [[0,0,0,0],[0,1.2,.75,-.4],[0,.5,2.6,-1.8]]){
  const fore=(q[2]-q[1])/rad;
  expect(referenceAngle(2,q[1]/rad,fore)).toBeCloseTo(q[2],9);
  expect(referenceAngle(3,fore,Math.atan2(Math.sin(pitch(q)),Math.cos(pitch(q)))/rad)).toBeCloseTo(q[3],9);
 }
});
