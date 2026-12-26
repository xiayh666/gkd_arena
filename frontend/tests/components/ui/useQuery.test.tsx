import * as Effect from 'effect/Effect';
import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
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
