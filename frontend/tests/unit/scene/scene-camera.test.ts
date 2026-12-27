import {expect, test} from 'vitest';
import {PerspectiveCamera, Vector3} from 'three';
import {preserveCamera} from '@/scene/scene-camera';

test('restores pan, orbit distance, zoom and manual roll while retaining viewport resize', () => {
  const camera = new PerspectiveCamera(57, 1.4, 0.01, 10000);
  const target = new Vector3(3, -2, 1);
  camera.position.set(5, 7, 4);
  camera.up.set(0, 0, 1);
  camera.lookAt(target);
  camera.rotateZ(0.35);
  camera.zoom = 1.8;
  camera.focus = 4;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const initial = camera.clone();
  const pivot = target.clone();
  const restore = preserveCamera(camera, target);

  // Follow a moving robot, change the viewing angle, then open a dock.
  target.set(45, -15, 3);
  camera.position.set(45, -15.001, 5);
  camera.up.set(0, 1, 0);
  camera.lookAt(target);
  camera.zoom = 1;
  camera.focus = 10;
  camera.fov = 45;
  camera.aspect = 0.9;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  restore();

  expect(target).toEqual(pivot);
  expect(camera.position).toEqual(initial.position);
  expect(camera.quaternion.toArray()).toEqual(initial.quaternion.toArray());
  expect(camera.position.distanceTo(target)).toBe(initial.position.distanceTo(pivot));
  expect(camera.up).toEqual(initial.up);
  expect(camera.zoom).toBe(initial.zoom);
  expect(camera.focus).toBe(initial.focus);
  expect(camera.fov).toBe(initial.fov);
  expect(camera.matrixWorld).toEqual(initial.matrixWorld);
  expect(camera.aspect).toBe(0.9);
  initial.aspect = camera.aspect;
  initial.updateProjectionMatrix();
  expect(camera.projectionMatrix).toEqual(initial.projectionMatrix);
});
