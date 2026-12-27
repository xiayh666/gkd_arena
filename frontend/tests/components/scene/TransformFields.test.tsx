import {useState} from 'react';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import * as Effect from 'effect/Effect';
import type {SceneInstance, SceneObject} from '@/api';
import {applyEdit, type SceneEdit} from '@/scene/edits';
import TransformFields from '@/scene/TransformFields';

afterEach(cleanup);

const robot:SceneInstance = {
  id:'alpha', template:'base', translation_m:[1,2,3], yaw_rad:Math.PI/2, programs:null,
};
const box:SceneObject = {
  id:'solid', geometry:{kind:'box', size_m:[1,2,3]}, translation_m:[1,2,3],
  yaw_rad:0, roll_rad:Math.PI/4, pitch_rad:-Math.PI/6, color:'#657080', mass_kg:3,
};
const input = (name:string) => screen.getByRole('spinbutton', {name});
const enter = (name:string, value:string) => fireEvent.change(input(name), {target:{value}});

// Use the scene's real edit operation to drive the next render. This checks
// linked fields and Escape against the continuously edited draft.
function Inspector({entity, changed}:{entity:SceneInstance | SceneObject; changed:(action:SceneEdit)=>void}) {
  const [current,setCurrent] = useState(entity);
  return <TransformFields entity={current} disabled={false} apply={action => {
    changed(action);
    const draft = 'geometry' in current ? {id:'test',robots:[],objects:[current]} : {id:'test',robots:[current]};
    const result = Effect.runSync(applyEdit(draft, [], null, action));
    setCurrent(result.draft.robots[0] ?? result.draft.objects![0]);
  }}/>;
}

test('nine fields display metres, degrees and legacy defaults and emit one component at a time', () => {
  const changed = vi.fn();
  render(<Inspector entity={robot} changed={changed}/>);
  expect(screen.getAllByRole('spinbutton')).toHaveLength(9);
  expect(input('X 旋转（°）')).toHaveValue(0);
  expect(input('Y 旋转（°）')).toHaveValue(0);
  expect(input('Z 旋转（°）')).toHaveValue(90);
  for (const axis of ['X','Y','Z']) expect(input(axis+' 缩放')).toHaveValue(1);
  enter('Y 位置（米）', '-2.375');
  expect(changed).toHaveBeenLastCalledWith({type:'coordinate', id:'alpha', axis:1, value:-2.375});
  for (const [axis, angle, key] of [['X', -30, 'roll_rad'], ['Y', 22.5, 'pitch_rad'], ['Z', 180, 'yaw_rad']] as const) {
    enter(axis+' 旋转（°）', String(angle));
    expect(changed).toHaveBeenLastCalledWith({
      type:'pose', id:'alpha', value:{[key]:expect.closeTo(angle * Math.PI / 180, 12)},
    });
  }
  expect(input('Y 位置（米）')).toHaveValue(-2.375);
  expect(input('X 位置（米）')).toHaveValue(1);
});

test('Escape restores the exact stored angle and Enter keeps the new value', () => {
  const changed = vi.fn();
  // A degrees-to-radians round trip of 0.33 differs by one floating point bit.
  render(<Inspector entity={{...box, yaw_rad:0.33}} changed={changed}/>);
  expect(input('X 旋转（°）')).toHaveValue(45);
  expect(input('Y 旋转（°）')).toHaveValue(-30);
  const yaw = input('Z 旋转（°）');
  yaw.focus();
  enter('Z 旋转（°）','-45');
  fireEvent.keyDown(yaw, {key:'Escape'});
  expect(changed).toHaveBeenLastCalledWith({type:'pose', id:'solid', value:{yaw_rad:0.33}});
  expect(yaw).toHaveValue(Number((0.33 * 180 / Math.PI).toFixed(6)));
  expect(yaw).not.toHaveFocus();
  yaw.focus();
  enter('Z 旋转（°）','15');
  fireEvent.keyDown(yaw, {key:'Enter'});
  expect(yaw).toHaveValue(15);
  expect(changed).toHaveBeenCalledTimes(3);
});

test('uniform scale mirrors valid values and never commits invalid or incomplete input', () => {
  const changed = vi.fn();
  render(<Inspector entity={robot} changed={changed}/>);
  const scale = input('X 缩放');
  expect(scale).toHaveAttribute('min','0.01');
  expect(scale).toHaveAttribute('max','100');
  scale.focus();
  for (const invalid of ['0','-1','0.009','100.01']) {
    enter('X 缩放', invalid);
    expect(scale).toHaveAttribute('aria-invalid','true');
    expect(input('Y 缩放')).toHaveValue(1);
  }
  enter('X 缩放','');
  expect(changed).not.toHaveBeenCalled();
  fireEvent.blur(scale);
  expect(scale).toHaveValue(1);
  for (const value of [0.01, 100]) {
    enter('X 缩放', String(value));
    expect(changed).toHaveBeenLastCalledWith({type:'scale', id:'alpha', axis:0, value});
    expect(input('Y 缩放')).toHaveValue(value);
    expect(input('Z 缩放')).toHaveValue(value);
  }
});

test('cylinder radius and height stay independent, and Escape restores both linked axes', () => {
  render(<Inspector entity={{...box, geometry:{kind:'cylinder',radius_m:0.5,height_m:1},scale:[1.5,1.5,4]}}
    changed={vi.fn()}/>);
  const y = input('Y 缩放');
  y.focus();
  enter('Y 缩放','2');
  expect(input('X 缩放')).toHaveValue(2);
  expect(input('Z 缩放')).toHaveValue(4);
  fireEvent.keyDown(y, {key:'Escape'});
  expect(y).toHaveValue(1.5);
  expect(input('X 缩放')).toHaveValue(1.5);
  enter('Z 缩放','3');
  expect(y).toHaveValue(1.5);
  expect(input('Z 缩放')).toHaveValue(3);
});

test('switching entities discards incomplete text and simulation locks all fields', () => {
  const apply = vi.fn();
  const {rerender} = render(<TransformFields entity={box} disabled={false} apply={apply}/>);
  enter('Y 缩放', '101');
  expect(input('Y 缩放')).toHaveAttribute('aria-invalid','true');
  rerender(<TransformFields entity={robot} disabled apply={apply}/>);
  expect(input('Y 缩放')).toHaveValue(1);
  expect(input('Y 缩放')).toHaveAttribute('aria-invalid','false');
  for (const field of screen.getAllByRole('spinbutton')) expect(field).toBeDisabled();
  expect(apply).not.toHaveBeenCalled();
});
