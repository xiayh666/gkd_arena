import {expect,test} from 'vitest';
import {fk,limits} from '@/teaching/arm-se3';
import {grasp,closure,pairedPlan,pairAt,pairedFrame} from '@/teaching/paired-arm';

const start=[[0,1.1,1.35,-.2],[0,.83,1.14,-.14]];
test('unequal arm starts translate together while preserving the rigid attachment',()=>{
 for(const side of [0,1]){
  const goal=fk(start[side]);
  goal.p.z+=.035;
  const lock=grasp(start);
  const path=pairedPlan(start,side,goal,lock);
  for(let j=0;j<=100;j++){
   const q=pairAt(path,j*path.duration/100);
   const error=closure(q,lock);
   expect(error.mm).toBeLessThan(5);
   expect(error.degrees).toBeLessThan(1.2);
   q.forEach((arm,s)=>arm.forEach((x,i)=>{
    expect(x).toBeGreaterThanOrEqual(limits(s)[i][0]-1e-9);
    expect(x).toBeLessThanOrEqual(limits(s)[i][1]+1e-9);
   }));
  }
  const end=path.points.at(-1)!;
  for(const s of [0,1])expect(fk(end[s]).p.z-fk(start[s]).p.z).toBeCloseTo(.035,2);
  expect(end[0]).not.toEqual(end[1]);
 }
});
test('refuses a lateral translation impossible for a fixed yaw pair',()=>{
 const goal=fk(start[0]);goal.p.x+=.04;
 expect(()=>pairedPlan(start,0,goal,grasp(start))).toThrow();
});
test('leased dual frame matches the native controller fixture',()=>{
 const pad=[0,0,0,0,0,2,2,0,0,3,0,0,0];
 pairedFrame([[10,20,25,30],[-40,50,60,-70]].map(q=>q.map(x=>x*Math.PI/660)),pad);
 expect(pad).toEqual([10,20,0,0,25,2,2,-28548,-3167,3,1,0,59975]);
});
