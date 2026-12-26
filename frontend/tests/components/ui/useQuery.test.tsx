import * as Effect from 'effect/Effect';
import {act, cleanup, renderHook, waitFor} from '../../fixtures/render';
import {afterEach, expect, test} from 'vitest';
import {fromPromise} from '@/core/tasks';
import {useQuery} from '@/ui/useQuery';

afterEach(cleanup);

test('same-key refresh keeps data but a change of identity hides it and aborts the old read', async () => {
  let initial = true;
  const pending: {signal: AbortSignal; resolve: (value: string) => void}[] = [];
  const {result, rerender, unmount} = renderHook(({key}) =>
    useQuery(key, () => initial ? Effect.succeed('alice') : fromPromise(signal =>
      new Promise<string>(resolve => pending.push({signal, resolve})))), {initialProps: {key:'1'}});
  await waitFor(() => expect(result.current.data).toBe('alice'));
  initial = false;
  act(() => result.current.reload());
  expect(result.current).toMatchObject({data:'alice', status:'pending'});
  rerender({key:'2'});
  expect(result.current.data).toBeUndefined();
  expect(pending[0].signal.aborted).toBe(true);
  await act(async () => { pending[1].resolve('bob'); pending[0].resolve('stale'); });
  await waitFor(() => expect(result.current.data).toBe('bob'));
  act(() => result.current.reload());
  unmount();
  expect(pending[2].signal.aborted).toBe(true);
});

test('a confirmed mutation wins over a pending refresh and over late replies', async () => {
  const waiting: {signal: AbortSignal; resolve: (value: string[]) => void}[] = [];
  const {result} = renderHook(() => useQuery('variants', () => fromPromise(signal =>
    new Promise<string[]>(resolve => waiting.push({signal, resolve})))));
  await act(async () => { waiting[0].resolve(['a']); });
  await waitFor(() => expect(result.current.data).toEqual(['a']));
  const update = result.current.update;
  act(() => result.current.reload());
  expect(result.current.status).toBe('pending');
  act(() => update(values => [...values, 'b']));
  expect(waiting[1].signal.aborted).toBe(true);
  await act(async () => { waiting[1].resolve(['a']); });
  expect(result.current).toMatchObject({status:'success', data:['a','b']});
});

test('an old mutation cannot affect a new reader even when returning to the same key', () => {
  const reads: string[] = [];
  const {result, rerender} = renderHook(({key}) => useQuery(key, () => {
    reads.push(key);
    return Effect.succeed([key]);
  }), {initialProps:{key:'one'}});
  const old = result.current;
  rerender({key:'two'});
  rerender({key:'one'});
  act(() => {
    old.update(values => [...values, 'unexpected']);
    old.reload();
  });
  expect(result.current.data).toEqual(['one']);
  expect(reads).toEqual(['one','two','one']);
});

test('a callback retained before disabling the same key cannot restart a read', () => {
  const reads: number[] = [];
  const {result, rerender} = renderHook(({enabled, value}) =>
    useQuery('same', () => { reads.push(value); return Effect.succeed(value); }, enabled),
    {initialProps:{enabled:true, value:1}});
  const prior = result.current;
  rerender({enabled:false, value:2});
  act(() => { prior.reload(); prior.update(() => -1); });
  expect(reads).toEqual([1]);
  expect(result.current.data).toBe(1);
  rerender({enabled:true, value:3});
  expect(reads).toEqual([1,3]);
  expect(result.current.data).toBe(3);
});
