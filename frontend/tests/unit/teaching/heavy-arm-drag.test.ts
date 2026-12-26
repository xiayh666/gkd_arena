import {expect,test} from 'vitest';
import {badge,distance,jointDrag,pickHandle,wrap,type Point} from '@/teaching/heavy-arm-drag';
import {armPoints} from '@/teaching/heavy-arm-drag';

test('both icons and all links remain individually selectable in folded and extended poses',()=>{
 for(const q of [[0,0,0,0],[0,-1.86,1.4,.15],[0,1.2,2.7,-.2],[0,.6,.3,-1.9]]){
  const points=armPoints(q);
  const zoom=Math.min(260,...points.map(([x,y])=>Math.min(134/Math.abs(x),76/Math.abs(y))));
  const nodes:Point[]=points.map(([x,y])=>[160+x*zoom,100-y*zoom]);
  const base=badge(nodes,0),tip=badge(nodes,3,base);
  expect(distance(base,tip)).toBeGreaterThan(28);
  const pick=(p:Point)=>pickHandle(p,nodes,base,tip);
  expect(pick(base)).toBe('base');
  expect(pick(tip)).toBe('tip');
  for(let i=0;i<3;++i){
   const [x,y]=nodes[i], [u,v]=nodes[i+1];
   expect(pick([(x+u)/2,(y+v)/2])).toBe(i);
  }
 }
});
test('angular drag crosses the branch cut without reversing and respects side and speed limits',()=>{
 expect(wrap(-Math.PI*2+.04)).toBeCloseTo(.04);
 expect(jointDrag(1,2,2,240)).toMatchObject({slot:6,rate:1});
 expect(jointDrag(0,1,-2,240)).toMatchObject({slot:1,rate:-1});
 expect(jointDrag(0,3,.001,240)).toMatchObject({slot:3,rate:0});
});

import {grabPoint,solveGrab} from '@/teaching/heavy-arm-drag';

test('IK tracks the actual fraction of each link, preserving downstream joints',()=>{
 const start=[.1,.4,.85,-.3];
 for(const link of [0,1,2]){
  const goal=start.slice();
  goal[1]+=.12;
  if(link>=1)goal[2]-=.08;
  const target=grabPoint(armPoints(goal),link,.57);
  const result=solveGrab(start,link,.57,target);
  expect(distance(grabPoint(armPoints(result),link,.57),target)).toBeLessThan(.0003);
  expect(result.slice(link+2)).toEqual(start.slice(link+2));
  if(link===1){
   expect(Math.abs(result[1]-start[1])).toBeGreaterThan(.05);
   expect(Math.abs(result[2]-start[2])).toBeGreaterThan(.04);
  }
 }
});

test('shoulder travels from rear to front through the upper semicircle',()=>{
 for(const angle of [0,Math.PI/2,179.999*Math.PI/180]){
  const [y,z]=armPoints([0,angle,0,0])[1];
  expect(z).toBeGreaterThanOrEqual(0);
  if(angle===Math.PI/2)expect(z).toBeCloseTo(.28868);
  else expect(Math.sign(y)).toBe(angle===0?-1:1);
 }
 expect(solveGrab([0,0,0,0],0,1,[-.2,-.1])[1]).toBeCloseTo(5*Math.PI/660,8);
 expect(solveGrab([0,0,0,0],0,1,[.2,0])[1]).toBeCloseTo(646*Math.PI/660,8);
});
