import {expect,test} from 'vitest';
import {fk,solvePose} from '@/teaching/arm-se3';
import {grasp,pairedPlan} from '@/teaching/paired-arm';
import {headGoal,headPose,seat} from '@/teaching/heavy-head';

const left=[0,.6,.9,.1],mate=fk(left);
mate.p.z+=.003;
const start=[left,solvePose(left,mate,1).q];
for(const side of [0,1]){
 test('paired head approaches above CAD seat from reference '+side,()=>{
  const path=pairedPlan(start,side,headGoal(side,true),grasp(start));
  const head=headPose(path.points.at(-1)!);
  const target=seat.clone();target.z+=.30;
  expect(head.p.distanceTo(target)).toBeLessThan(.004);
  expect(head.r.angleTo(headGoal(side,true).r)).toBeCloseTo(1.679,2);
  expect(()=>pairedPlan(start,side,headGoal(side,false),grasp(start))).toThrow();
 });
}
