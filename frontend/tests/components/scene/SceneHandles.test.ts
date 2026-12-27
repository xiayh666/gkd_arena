import {afterEach, expect, test, vi} from 'vitest';
import {SceneView} from '@/scene/scene-view';
import type {ObjectGeometry, SceneObject} from '@/api';

// Keep the actual Three.js controls, object matrices and event ordering. A
// headless DOM only needs a canvas in place of the GPU presentation layer.
vi.mock('three', async importOriginal => ({
  ...await importOriginal<typeof import('three')>(),
  WebGLRenderer:class {
    domElement = document.createElement('canvas');
    setPixelRatio() {}
    setClearColor() {}
    setSize() {}
    setAnimationLoop() {}
    dispose() {}
  },
}));

let scene:SceneView | undefined;
afterEach(() => {
  scene?.dispose();
  scene = undefined;
});

function setup(geometry:ObjectGeometry = {kind:'cylinder',radius_m:1,height_m:1}) {
  const commit = vi.fn();
  const view = scene = new SceneView(document.createElement('div'), vi.fn(), commit,
    {background:'#fff',primary:'#45f',text:'#111'}, () => { throw Error('unexpected asset read'); });
  const entity:SceneObject = {id:'solid', geometry, color:'#aabbcc', mass_kg:null,
    translation_m:[1,2,3], roll_rad:0.2, pitch_rad:-0.3, yaw_rad:0.4, scale:[1.25,1.25,2]};
  view.sync([], entity.id, false, {}, [entity]);
  view.mode('scale', true);
  const tool = view.transform;
  const object = tool.object;
  function start(axis:typeof tool.axis) {
    tool.axis = axis;
    tool.dragging = true;
  }
  function move(x:number, y:number, z:number) {
    object.scale.set(x, y, z);
    tool.dispatchEvent({type:'objectChange'});
  }
  return {view, object, tool, commit, entity, start, move};
}

test('scale previews update the selected primitive and release emits a single scale edit', () => {
  const {object,tool,commit,start,move} = setup();
  expect(tool.space).toBe('local');
  const rotation = object.rotation.clone();
  start('Y');
  move(1.25, -3, 2);
  expect(object.scale.toArray()).toEqual([0.01,0.01,2]);
  move(1.25, 2.38, 2);
  expect(object.scale.toArray()).toEqual([2.4,2.4,2]);
  expect(object.rotation.toArray()).toEqual(rotation.toArray());
  expect(commit).not.toHaveBeenCalled();
  tool.pointerUp(null);
  expect(commit).toHaveBeenCalledExactlyOnceWith('solid', {scale:[2.4,2.4,2]});
  start('XYZ');
  tool.pointerUp(null);
  expect(commit).toHaveBeenCalledOnce();
});

test('escape, lost capture and a tool change revert the original scale without committing', () => {
  const {view,object,tool,commit,entity,start,move} = setup({kind:'box',size_m:[1,1,1]});
  for (const cancel of [
    () => view.cancelDrag(),
    () => view.renderer.domElement.dispatchEvent(new Event('lostpointercapture')),
    () => view.mode('rotate', true),
  ]) {
    start('X');
    move(4,1.25,2);
    expect(object.scale.toArray()).toEqual([4,1.25,2]);
    cancel();
    expect(tool.dragging).toBe(false);
    expect(tool.axis).toBeNull();
    expect(object.scale.toArray()).toEqual(entity.scale);
    tool.pointerUp(null);
  }
  expect(tool.space).toBe('world');
  expect(tool.rotationSnap).toBe(Math.PI / 12);
  expect(commit).not.toHaveBeenCalled();
});

test('a simulation lock cancels the drag before detaching the handle', () => {
  const {view,object,tool,commit,entity,start,move} = setup();
  start('Z');
  move(1.25,1.25,4);
  view.sync([], entity.id, true, {}, [entity]);
  expect(tool.enabled).toBe(false);
  expect(tool.dragging).toBe(false);
  expect(object.scale.toArray()).toEqual(entity.scale);
  tool.pointerUp(null);
  expect(commit).not.toHaveBeenCalled();
});
