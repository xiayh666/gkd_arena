import {expect,test} from 'vitest';
import {obstacles,route,segment} from '@/teaching/arm-clearance';

const home=[0,0,0,0];
test('home opens normally and self contact or chassis overlap blocks execution',()=>{
 for(const side of [0,1]){
  expect(route(home,[0,0,.0001,0],side,home).path).toHaveLength(1);
  expect(route([.1,.1,.1,.1],[.1,.1,.44,.1],side,home).path).toHaveLength(1);
  expect(route([0,2,.3,0],home,side,home).path).toEqual([]);
  expect(route(home,[0,0,.44,0],side,home).path).toHaveLength(1);
  expect(route(home,[0,1,0,0],side,home).hit).toBe('本臂连杆');
  expect(route(home,[0,2,.3,0],side,home).hit).toBe('底盘或车轮');
 }
});
const other=[-.5,.6,2.7,0],start=[.5,1.3,1.6,-.2],end=[.2,.1,.9,.5];
test('an extended opposite arm blocks the segment even when both endpoints are clear',()=>{
 const check=obstacles(0,other);
 expect(check(start)).toBe('');
 expect(check(end)).toBe('');
 expect(segment(start,end,check)).toBe('另一臂');
});

// This exercises the full CAD collision search at the production sampling
// resolution. Keep its CI time budget separate from ordinary unit tests.
test('one waypoint clears the extended opposite arm', {timeout:15_000}, ()=>{
 const check=obstacles(0,other);
 const plan=route(start,end,0,other);
 expect(plan.path).toHaveLength(2);
 expect(segment(start,plan.path[0],check)).toBe('');
 expect(segment(plan.path[0],end,check)).toBe('');
});

test('the planner rejects an unreachable goal with the opposite arm extended', {timeout:15_000}, ()=>{
 expect(route(start,[.4,.2,1,.1],0,other).path).toEqual([]);
});

test('gravity-rest wrists can unfold through the verified gap without ignoring other links',()=>{
 for(const side of [0,1]){
  const rest=[0,0,0,38*Math.PI/180];
  expect(route(rest,[0,0,25*Math.PI/180,rest[3]],side,rest).path).toHaveLength(1);
  const sag=[.002,.00104,.00061,.65346];
  expect(route(sag,[.002,.00104,25*Math.PI/180,.65346],side,sag).path).toHaveLength(1);
  expect(route(rest,[0,2,.3,rest[3]],side,rest).path).toHaveLength(0);
 }
});

test('folded shoulders clear the drives before the new chassis interference',()=>{
 const arms=[.252336846,.4].map(yaw=>[yaw,-9e-8,-2.71e-7,.66322514]);
 for(const side of [0,1]){
  const start=arms[side],other=arms[1-side];
  expect(obstacles(side,other)(start)).toBe('');
  expect(route(start,start,side,other).hit).toBe('');
 }
});

test('1.0.7 folded right wrist intersects the fixed barrel at the previous yaw',()=>{
 // Direct FCL check on STL shells 1158,1160,1182–1186 against 1261.
 const right=[.821906259,-9e-8,-2.71e-7,.66322514];
 const left=[.252336846,-9e-8,-2.71e-7,.66322514];
 expect(obstacles(0,right)(left)).toBe('');
 expect(obstacles(1,left)(right)).toBe('底盘或车轮');
 expect(route(right,right,1,left).path).toEqual([]);
});
