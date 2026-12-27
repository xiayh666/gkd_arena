import {expect, test} from 'vitest';
import type {ObjectGeometry, SceneTransform} from '@/api';
import {scaleFromDrag, validScale} from '@/scene/transform';

type Scale = NonNullable<SceneTransform['scale']>;
const box:ObjectGeometry = {kind:'box', size_m:[1,1,1]};
const sphere:ObjectGeometry = {kind:'sphere', radius_m:0.3};
const cylinder:ObjectGeometry = {kind:'cylinder', radius_m:0.5, height_m:2};

test('uniform handles use only the active axes and never compound pointer moves', () => {
  for (const geometry of [undefined, sphere]) {
    const item = {geometry, scale:[2,2,2] as Scale};
    expect(scaleFromDrag(item, 'Y', [2, 3, 2], false)).toEqual([3,3,3]);
    expect(scaleFromDrag(item, 'Y', [2, 2.46, 2], true)).toEqual([2.5,2.5,2.5]);
    expect(scaleFromDrag(item, 'XZ', [4, 2, 3], false)).toEqual([3.5,3.5,3.5]);
    expect(item.scale).toEqual([2,2,2]);
  }
});

test('cylinder handles couple radial axes, boxes change each axis independently', () => {
  const item = {geometry:cylinder, scale:[3,3,2] as Scale};
  expect(scaleFromDrag(item, 'X', [4,3,2], false)).toEqual([4,4,2]);
  expect(scaleFromDrag(item, 'Z', [3,3,6], false)).toEqual([3,3,6]);
  expect(scaleFromDrag(item, 'XY', [2,3,2], false)).toEqual([2.5,2.5,2]);
  expect(scaleFromDrag(item, 'YZ', [3,2,5], false)).toEqual([2,2,5]);
  expect(scaleFromDrag({...item, geometry:box}, 'YZ', [3,2,5], false)).toEqual([3,2,5]);
  expect(scaleFromDrag({geometry:box}, 'X', [2,0,0], false)).toEqual([2,1,1]);
});

test('center handle preserves aspect ratios at snap steps and at both limits', () => {
  const item = {geometry:box, scale:[1,2,4] as Scale};
  expect(scaleFromDrag(item, 'XYZ', [1.24,2.48,4.96], true)).toEqual([1.2,2.4,4.8]);
  expect(scaleFromDrag(item, 'XYZ', [60,120,240], false)).toEqual([25,50,100]);
  expect(scaleFromDrag(item, 'XYZ', [-1,-2,-4], false)).toEqual([0.01,0.02,0.04]);
});

test('crossing the pivot never mirrors or collapses a model and invalid drags preserve the snapshot', () => {
  const item = {geometry:box, scale:[1.25,2,3] as Scale};
  expect(scaleFromDrag(item, 'XY', [-1,108,3], true)).toEqual([0.01,100,3]);
  for (const handle of [null,'E','X','XYZ']) {
    expect(scaleFromDrag(item, handle, [Infinity,0,0], false)).toEqual(item.scale);
    expect(scaleFromDrag(item, handle, [NaN,0,0], true)).toEqual(item.scale);
    expect(scaleFromDrag(item, handle, item.scale, true)).toEqual(item.scale);
  }
  for (const geometry of [undefined, sphere, cylinder, box]) {
    for (const handle of ['X','Y','Z','XZ','YZ','XY','XYZ']) {
      const scale = scaleFromDrag({geometry}, handle, [-2,0,300], false);
      expect(validScale({geometry,scale})).toBe(true);
    }
  }
});
