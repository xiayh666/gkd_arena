import * as Effect from 'effect/Effect';
import {Group} from 'three';
import {expect, test, vi} from 'vitest';
import {run} from '@/core/tasks';
import {ModelAssets} from '@/downloads/loadModel';
import {motionModel} from '@/simulation/display';

vi.mock('meshoptimizer/simplifier', () => ({MeshoptSimplifier:{supported:true, ready:Promise.resolve()}}));

test('the motion mesh follows the resolved source even if its URL is reused', async () => {
  let original = new Group();
  original.name = 'before';
  const withSource = Effect.provideService(ModelAssets, {
    scene: () => Effect.sync(() => original), world: () => Effect.never, outlines: () => Effect.succeed(null),
  });
  const read = withSource(motionModel('/robot.glb'));
  const first = await run(read);
  expect(first).not.toBe(original);
  expect(first.name).toBe('before');
  expect(await run(read)).toBe(first);
  expect(await run(withSource(motionModel('/robot.glb', true)))).not.toBe(first);

  original = new Group();
  original.name = 'after';
  const next = await run(read);
  expect(next).not.toBe(first);
  expect(next.name).toBe('after');
  expect(await run(read)).toBe(next);
});
