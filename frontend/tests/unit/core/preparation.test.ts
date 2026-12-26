import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {after, prepare, resource, when, type Resource} from '@/core/preparation';

function deferred<T>() {
  let resolve!: (value:T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return {promise, resolve};
}

test('parallel branches share their prerequisite only within an attempt', async () => {
  const read = vi.fn(() => 'project');
  const project = resource(read);
  const model = deferred<number>();
  const program = deferred<number>();
  const start = deferred<void>();
  const load = after([project], (_, name) => {
    expect(name).toBe('project');
    return model.promise;
  });
  const compile = after([project], () => {
    start.resolve();
    return program.promise;
  });
  const display = vi.fn((a:number, b:number) => a + b);
  const target = after([load, compile], (_, a, b) => display(a, b));
  const result = prepare(target, new AbortController().signal);
  await start.promise;
  expect(read).toHaveBeenCalledOnce();
  program.resolve(7);
  expect(display).not.toHaveBeenCalled();
  model.resolve(5);
  await expect(result).resolves.toBe(12);
  expect(display).toHaveBeenCalledOnce();
  await prepare(target, new AbortController().signal);
  expect(read).toHaveBeenCalledTimes(2);
});

test('a switch and a hook can gate a non-visual operation without a polling loop', async () => {
  const subscribed = deferred<() => void>();
  let enabled = false;
  const remove = vi.fn();
  const start = vi.fn();
  const switchOn = when(() => enabled, changed => {
    subscribed.resolve(changed);
    return remove;
  });
  const hook = resource(async () => 'approved');
  const result = prepare(after([switchOn, hook], (_, _enabled, value) => start(value)), new AbortController().signal);
  const changed = await subscribed.promise;
  changed();
  expect(start).not.toHaveBeenCalled();
  enabled = true;
  changed();
  await result;
  expect(remove).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledExactlyOnceWith('approved');
});

test('a failing dependency releases blocked siblings and does not execute the target', async () => {
  const unsubscribe = vi.fn();
  const blocked = when(() => false, () => unsubscribe);
  const fail = resource(() => { throw Error('missing'); });
  const action = vi.fn();
  const target = after([blocked, fail], () => action());
  await expect(prepare(target, new AbortController().signal)).rejects.toThrow('missing');
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(action).not.toHaveBeenCalled();
});

test('cancelling stops waiting even if a loader ignores the signal', async () => {
  const started = deferred<void>();
  const slow = deferred<number>();
  const controller = new AbortController();
  const action = vi.fn();
  const result = prepare(after([resource(() => {
    started.resolve();
    return slow.promise;
  })], () => action()), controller.signal);
  await started.promise;
  controller.abort();
  await expect(result).rejects.toMatchObject({name:'AbortError'});
  slow.resolve(10);
  await slow.promise;
  expect(action).not.toHaveBeenCalled();
});

test('a circular dependency fails instead of leaving a permanent pending operation', async () => {
  const dependencies: Resource<unknown>[] = [];
  const task: Resource<void> = {dependencies, evaluate:() => Effect.void};
  dependencies.push(task);
  await expect(prepare(task, new AbortController().signal)).rejects.toThrow('循环依赖');
});
