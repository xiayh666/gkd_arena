import {StrictMode} from 'react';
import {act, cleanup, renderHook, waitFor} from '../../fixtures/render';
import {afterEach, expect, test, vi} from 'vitest';
import {after, resource, when} from '@/core/preparation';
import {usePreparedView} from '@/ui/usePreparedView';

afterEach(cleanup);

test('a business hook can delay entry after rendering, independently of the UI', async () => {
  let allowed = false;
  let changed!: () => void;
  const release = vi.fn();
  const onOpen = vi.fn();
  const onError = vi.fn();
  const {result, rerender} = renderHook(({selected}:{selected:string|null}) => usePreparedView<{id:string}>({
    selected, onOpen, onError, onBack:vi.fn(),
    plan(id, frame) {
      const access = when(() => allowed, notify => { changed = notify; return release; });
      return {
        content: resource(() => ({id})),
        ready: after([frame, access], () => undefined),
      };
    },
  }), {initialProps:{selected:null as string|null}, wrapper:StrictMode});
  act(() => result.current.open('one'));
  await waitFor(() => expect(result.current.content?.id).toBe('one'));
  const content = result.current.content;
  await act(async () => { result.current.preparation!.onReady(); });
  expect(result.current.visible).toBe(false);
  expect(onOpen).not.toHaveBeenCalled();
  await act(async () => { allowed = true; changed(); });
  expect(release).toHaveBeenCalledOnce();
  expect(onOpen).toHaveBeenCalledExactlyOnceWith('one');
  expect(result.current.visible).toBe(false);
  rerender({selected:'one'});
  expect(result.current.visible).toBe(true);
  expect(result.current.content).toBe(content);
  expect(result.current.preparation).toBeUndefined();
  expect(onError).not.toHaveBeenCalled();
});

test('leaving a workspace cancels pending work and ignores late results', async () => {
  const onOpen = vi.fn(), onError = vi.fn();
  let signal!: AbortSignal;
  const {result, unmount} = renderHook(() => usePreparedView({
    selected:null, onOpen, onError, onBack:vi.fn(),
    plan: (id, ready) => ({content:resource(s => {signal = s; return id;}), ready}),
  }));
  act(() => result.current.open('one'));
  await waitFor(() => expect(result.current.content).toBe('one'));
  const callbacks = result.current.preparation!;
  unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { callbacks.onReady(); callbacks.onLoadError('late'); });
  expect(onOpen).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});

test('a stale directory click never disposes a new direct-link preparation', async () => {
  const onOpen = vi.fn();
  const {result, rerender} = renderHook(({selected}:{selected:string|null}) => usePreparedView({
    selected, onOpen, onError:vi.fn(), onBack:vi.fn(),
    plan:(id, ready) => ({content:resource(() => id), ready}),
  }), {initialProps:{selected:null as string|null}});
  const earlier = result.current.open;
  rerender({selected:'current'});
  await waitFor(() => expect(result.current.content).toBe('current'));
  act(() => earlier('another'));
  await act(async () => { result.current.preparation!.onReady(); });
  expect(result.current.visible).toBe(true);
  expect(result.current.content).toBe('current');
  expect(onOpen).not.toHaveBeenCalled();
});
