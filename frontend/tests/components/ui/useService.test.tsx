import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';
import {StrictMode} from 'react';
import {afterEach, expect, test, vi} from 'vitest';
import {useService} from '@/ui/useService';
import {useCommand} from '@/ui/useCommand';
import {fromPromise} from '@/core/tasks';
import {act, cleanup, renderHook, waitFor} from '../../fixtures/render';

class Document extends Context.Service<Document, {id: string}>()('test/Document') {}
const changes = Effect.map(Document, doc => Stream.make(doc.id));
const read = Effect.map(Document, doc => doc.id);
afterEach(cleanup);

test('a pending service stays unavailable and retained actions never attach to a later selection', async () => {
  const gate = Deferred.makeUnsafe<void>();
  const released = vi.fn();
  const delayed = Layer.effect(Document, Effect.gen(function*() {
    yield* Effect.addFinalizer(() => Effect.sync(released));
    yield* Deferred.await(gate);
    return {id:'pending'};
  }));
  const selected = Layer.succeed(Document, {id:'selected'});
  const {result, rerender} = renderHook(({layer}: {layer: Layer.Layer<Document> | null}) =>
    useService(layer, changes, 'initial'), {initialProps:{layer:delayed as Layer.Layer<Document> | null}, wrapper:StrictMode});
  const old = result.current;
  expect(old.ready).toBe(false);
  expect(old.access(read)).toBeUndefined();
  rerender({layer:selected});
  expect(released).toHaveBeenCalled();
  await act(async () => { Deferred.doneUnsafe(gate, Effect.void); });
  await waitFor(() => expect(result.current.state).toBe('selected'));
  const first = result.current;
  expect(first.ready).toBe(true);
  expect(first.access(read)).toBe('selected');
  rerender({layer:null});
  expect(result.current.ready).toBe(false);
  expect(result.current.state).toBe('initial');
  rerender({layer:selected});
  expect(old.execute(read)).toBeUndefined();
  expect(first.execute(read)).toBeUndefined();
  expect(result.current.access(read)).toBe('selected');
});

test('the initial snapshot and commands become available after asynchronous acquisition', async () => {
  const gate = Deferred.makeUnsafe<void>();
  const layer = Layer.effect(Document, Effect.as(Deferred.await(gate), {id:'loaded'}));
  const {result} = renderHook(() => useService(layer, changes, 'empty'));
  expect(result.current.ready).toBe(false);
  await act(async () => { Deferred.doneUnsafe(gate, Effect.void); });
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.state).toBe('loaded');
  expect(result.current.access(read)).toBe('loaded');
});

test('changing command identity cancels the previous submission and excludes stale completions', async () => {
  const {result, rerender} = renderHook(({id}) => useCommand(id), {initialProps:{id:'one'}});
  const events = {success:vi.fn(), failure:vi.fn(), settled:vi.fn()};
  const abort = vi.fn(), task = fromPromise(signal => new Promise<string>(() => signal.addEventListener('abort', abort)));
  const first = result.current;
  let pending!: Promise<string | undefined>;
  act(() => { pending = first.submit(task, events); });
  expect(result.current.busy).toBe(true);
  rerender({id:'two'});
  expect(abort).toHaveBeenCalledOnce();
  await act(async () => { await pending; });
  expect(result.current.busy).toBe(false);
  rerender({id:'one'});
  await act(async () => { await first.submit(Effect.succeed('late'), events); });
  expect(events.success).not.toHaveBeenCalled();
  expect(events.failure).not.toHaveBeenCalled();
  expect(events.settled).not.toHaveBeenCalled();
  await act(async () => { await result.current.submit(Effect.succeed('saved'), events); });
  expect(events.success).toHaveBeenCalledExactlyOnceWith('saved');
  expect(events.settled).toHaveBeenCalledOnce();
});

test('a synchronous result queued for delivery cannot reach a replacement selection', async () => {
  const one = Layer.succeed(Document, {id:'one'});
  const two = Layer.succeed(Document, {id:'two'});
  const {result, rerender} = renderHook(({layer}) => useService(layer, changes, 'empty'), {initialProps:{layer:one}});
  const pending = result.current.execute(read);
  rerender({layer:two});
  const exit = await pending;
  expect(exit?._tag).toBe('Failure');
  expect(result.current.access(read)).toBe('two');
});
