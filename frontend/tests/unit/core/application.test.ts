import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {expect, test, vi} from 'vitest';
import {launch} from '@/core/application';
import {mount, startApplication, value} from '../../fixtures/application';

class Root extends Context.Service<Root, {log: string[]}>()('test/Root') {}
class Selection extends Context.Service<Selection, {id: number}>()('test/Selection') {}

test('two mounts share the parent and independently own their local service and jobs', async () => {
  const log: string[] = [];
  const root = await startApplication(Layer.effect(Root, Effect.acquireRelease(
    Effect.succeed({log}), () => Effect.sync(() => { log.push('root'); }),
  )));
  let next = 0;
  const selection = Layer.effect(Selection, Effect.gen(function*() {
    const host = yield* Root;
    const id = ++next;
    yield* Effect.addFinalizer(() => Effect.sync(() => { host.log.push('selection ' + id); }));
    return {id};
  }));
  const one = await mount(root.app, selection);
  const two = await mount(root.app, selection);
  expect(one.app.read(Root)).toBe(two.app.read(Root));
  expect(one.app.read(Selection)).not.toBe(two.app.read(Selection));
  const job = Effect.gen(function*() {
    const {id} = yield* Selection;
    yield* Effect.ensuring(Effect.never, Effect.sync(() => { log.push('job ' + id); }));
  });
  one.app.dispatch(job);
  two.app.dispatch(job);
  one.release();
  one.release();
  await vi.waitFor(() => expect(log).toEqual(['job 1','selection 1']));
  const late = await one.app.execute(Effect.sync(() => log.push('stale command')));
  expect(late._tag === 'Failure' && Cause.hasInterruptsOnly(late.cause)).toBe(true);
  expect(one.app.access(Effect.succeed(1))).toBeUndefined();
  expect(await value(two.app, Selection)).toEqual({id:2});
  await root.close();
  expect(log).toEqual(['job 1','selection 1','job 2','selection 2','root']);
  expect(root.defects).toEqual([]);
});

test('cancelling asynchronous acquisition unwinds partially opened resources without publishing', async () => {
  const gate = Deferred.makeUnsafe<void>();
  const acquired = vi.fn(), released = vi.fn(), ready = vi.fn(), defect = vi.fn();
  const delayed = Layer.effect(Root, Effect.gen(function*() {
    yield* Effect.acquireRelease(Effect.sync(acquired), () => Effect.sync(released));
    yield* Deferred.await(gate);
    return {log:[]};
  }));
  const close = launch(delayed, ready, defect);
  await vi.waitFor(() => expect(acquired).toHaveBeenCalledOnce());
  await close();
  Deferred.doneUnsafe(gate, Effect.void);
  expect(released).toHaveBeenCalledOnce();
  expect(ready).not.toHaveBeenCalled();
  expect(defect).not.toHaveBeenCalled();
});

test('failures reach the caller, defects reach the host, and synchronous access never leaks a suspended job', async () => {
  const root = await startApplication(Layer.empty);
  const success = vi.fn(), failure = vi.fn(), cleanup = vi.fn();
  try {
    root.app.observe(Effect.fail(Error('command')), {success, failure});
    expect(failure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message:'command'}));
    const cancel = root.app.observe(Effect.never, {success, failure});
    cancel();
    expect(success).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledOnce();
    expect(root.defects).toEqual([]);
    expect(root.app.access(Effect.ensuring(Effect.never, Effect.sync(cleanup)))).toBeUndefined();
    expect(cleanup).toHaveBeenCalledOnce();
    await root.app.execute(Effect.die(Error('unexpected')));
    root.app.dispatch(Effect.die(Error('dispatched')));
    expect(root.defects.map(error => error.message)).toEqual(['同步读取不能等待异步任务', 'unexpected', 'dispatched']);
  } finally { await root.close(); }
});

test('an already cancelled command never starts and a bad observer is reported by its host', async () => {
  const root = await startApplication(Layer.empty);
  const write = vi.fn();
  try {
    const result = await root.app.execute(Effect.sync(write), {signal:AbortSignal.abort()});
    expect(result._tag === 'Failure' && Cause.hasInterruptsOnly(result.cause)).toBe(true);
    expect(write).not.toHaveBeenCalled();
    root.app.observe(Effect.void, {success:() => { throw Error('callback'); }, failure:vi.fn()});
    expect(root.defects.map(error => error.message)).toEqual(['callback']);
  } finally { await root.close(); }
});
