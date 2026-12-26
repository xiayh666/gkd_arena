import * as Effect from 'effect/Effect';
import {act, cleanup, renderHook} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import {useRevision} from '@/ui/useRevision';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test('a delayed editor callback cannot change, discard or retry a different identity', () => {
  const local = new Map<string,string>();
  vi.stubGlobal('localStorage', {
    getItem:(key:string) => local.get(key) ?? null, setItem:(key:string, raw:string) => local.set(key, raw),
    removeItem:(key:string) => local.delete(key),
  });
  const save = vi.fn((revision:string, value:string) => Effect.succeed({revision, value}));
  const {result, rerender} = renderHook(({key}) =>
    useRevision<{revision:string; value:string},string>(key, {revision:'initial', value:key}, {
      value: doc => doc.value, valid:() => true, decode:() => undefined, encode: value => ({value}), save,
    }), {initialProps:{key:'first'}});
  const previous = result.current;
  rerender({key:'second'});
  act(() => {
    previous.change('unexpected');
    previous.retry();
    previous.discard({revision:'old', value:'old document'});
  });
  expect(result.current).toMatchObject({draft:'second', dirty:false});
  rerender({key:'first'});
  act(() => previous.modify(() => 'unexpected'));
  expect(result.current).toMatchObject({draft:'first', dirty:false});
  expect(save).not.toHaveBeenCalled();
  expect(local.size).toBe(0);
});
