import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {activate, type Preparation} from '@/core/activation';
import {task, when} from '@/core/preparation';

test('a staged lease survives publication and is released exactly once on exit', async () => {
  const release = vi.fn();
  const acquire = vi.fn(() => ({id: 7}));
  const content = task(Effect.acquireRelease(Effect.sync(acquire), () => Effect.sync(release)));
  let ready!: Preparation;
  const stage = vi.fn(), publish = vi.fn(), cancel = vi.fn();
  const dispose = activate(frame => ({content, ready: frame}), {
    waiting(callbacks) { ready = callbacks; }, stage, publish, cancel,
  });
  await vi.waitFor(() => expect(stage).toHaveBeenCalledOnce());
  expect(publish).not.toHaveBeenCalled();
  ready.onReady();
  await vi.waitFor(() => expect(publish).toHaveBeenCalledExactlyOnceWith(stage.mock.calls[0][0]));
  ready.onDefer();
  ready.onLoadError('late');
  expect(cancel).not.toHaveBeenCalled();
  expect(acquire).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
  dispose();
  dispose();
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
});

test('abandoning a plan detaches its subscriptions even if its first frame never arrives', async () => {
  const unsubscribe = vi.fn(), publish = vi.fn(), cancel = vi.fn();
  let ready!: Preparation;
  const dispose = activate(frame => ({content: when(() => false, () => unsubscribe), ready: frame}), {
    waiting(callbacks) { ready = callbacks; }, stage: vi.fn(), publish, cancel,
  });
  ready.onDefer();
  ready.onReady();
  dispose();
  await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
  expect(publish).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledOnce();
});
