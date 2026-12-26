import {expect,test} from 'vitest';
import {LeftTrajectory} from '@/teaching/heavy-trajectory';
import {encoderTargets,encoderBounds,encoderJoints} from '@/teaching/heavy-limits';
import {teachingTarget} from '@/teaching/arm-se3';

test('folded encoder references retain signed direct drive and unwrapped stops',()=>{
 const folded=encoderTargets([0,0,0,38*Math.PI/180]);
 const rest=[-.139048,-3.0513321259588015,-3.0783169298847937,-6.188554192118877];
 const soft=[[-.234253,.077086],[-3.031332,.026306],[-5.938110,-3.098317],[-6.168554,-3.450934]];
 rest.forEach((p,i)=>{
  expect(folded[i]).toBeCloseTo(p,9);
  const bounds=encoderBounds(i);
  soft[i].forEach((x,j)=>expect(bounds.soft?.[j]).toBeCloseTo(x,5));
  expect(bounds.plan[0]).toBeGreaterThanOrEqual(bounds.soft![0]);
  expect(bounds.plan[1]).toBeLessThanOrEqual(bounds.soft![1]);
 });
 expect(encoderJoints(rest)[3]).toBeCloseTo(38*Math.PI/180,9);
});

test('matches motor3.ArmTrajectory at 5 ms including retarget and lower braking limit',()=>{
 const path=new LeftTrajectory([0,.2,.4,-.6],0);
 // Reference samples from the real menu 4 planner with stick-rounded goals.
 const expected=[
  [-.2031457826,-2.6882821624,-3.6413668934,-4.7622791128],
  [-.2037910518,-2.1019852412,-4.2276638147,-4.2552003309],
  [-.1935385188,-1.7436276445,-4.5860214113,-4.0886490236],
  [-.0332529434,-1.2957338021,-5.0339152537,-4.1214665031],
  [-.0302796674,-1.8250908443,-4.9775524887,-4.9427079116],
  [-.0302796674,-2.5515332947,-4.9775524886,-5.8252083751],
 ];
 [120,240,300,500,800,1600].forEach((step,k)=>{
  const q=path.advance(step<=240?[.24,2.4,2.1,-1.5]:[-.4,.5,1.9,.3],step*5,
   step<=240?{speed:1.3,acceleration:1.2}:{speed:.7,acceleration:.4},1);
  encoderTargets(q).forEach((v,i)=>expect(v).toBeCloseTo(expected[k][i],8));
 });
 expect(path.doneAt).not.toBeNull();
});

test('all transmitted positions stay on the calibrated arc even after reversal',()=>{
 const path=new LeftTrajectory([0,0,0,38*Math.PI/180],0);
 for(let t=0;t<8000;t+=20){
  const goal=Array(4).fill(t<1800?10:-10);
  const q=path.advance(goal,t,{speed:2,acceleration:1.2},1);
  encoderTargets(teachingTarget(q,0)).forEach((p,i)=>{
   const {soft}=encoderBounds(i);
   expect(p).toBeGreaterThanOrEqual(soft![0]);
   expect(p).toBeLessThanOrEqual(soft![1]);
  });
 }
});
