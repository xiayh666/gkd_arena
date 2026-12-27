import {expect, test} from 'vitest';
import type {SceneObject} from '@/api';
import {planProjection} from '@/simulation/plan-projection';

const box: SceneObject = {
  id:'sample', translation_m:[1,2,3], yaw_rad:0, scale:[3,2,.5],
  geometry:{kind:'box', size_m:[2,4,6]}, color:'#000', mass_kg:null,
};

function expectSize({polygon}: ReturnType<typeof planProjection>, width: number, height: number) {
  const span = (i: number) => {
    const values = polygon!.map(point => point[i]);
    return Math.max(...values) - Math.min(...values);
  };
  expect(span(0)).toBeCloseTo(width);
  expect(span(1)).toBeCloseTo(height);
}

test('local scale precedes ZYX orientation, and the worker quaternion replaces the initial pose', () => {
  const pose = {...box, roll_rad:Math.PI/2, yaw_rad:Math.PI/2};
  const projected = planProjection(pose);
  expect(projected).toMatchObject({x:1,y:-2});
  expectSize(projected,3,6);
  const live = planProjection(box,{id:'sample',base:[4,5,6,.5,.5,.5,.5]});
  expect(live).toMatchObject({x:4,y:-5});
  expectSize(live,3,6);
  expectSize(planProjection(pose,{id:'sample',base:[1,2,3,1,0,0,0]}),6,8);
  expectSize(planProjection({...box, pitch_rad:Math.PI/2}),3,8);
});

test('a cylinder tilts onto its side, while a sphere preserves its scaled radius', () => {
  const tube: SceneObject = {...box, geometry:{kind:'cylinder', radius_m:.3, height_m:3}, scale:[2,2,4]};
  expectSize(planProjection(tube),1.2,1.2);
  expectSize(planProjection({...tube, roll_rad:Math.PI/2}),1.2,12);
  const ball = planProjection({...tube, geometry:{kind:'sphere', radius_m:.3}, scale:[2,2,2], pitch_rad:1});
  expect(ball.radius).toBeCloseTo(.6);
  expect(ball.polygon).toBeUndefined();
});

test('a yaw-only legacy box retains its original geometry and a tilted chassis stays visible', () => {
  expectSize(planProjection({...box, scale:undefined, yaw_rad:Math.PI/2}),4,2);
  const robot = planProjection({id:'r', template:'heavy', translation_m:[0,0,0],
    yaw_rad:0, pitch_rad:Math.PI/2, scale:[2,2,2], programs:null});
  expectSize(robot,.64,1);
});
