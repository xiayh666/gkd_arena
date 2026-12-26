import * as Effect from 'effect/Effect';
import {renderHook} from '@testing-library/react';
import {expect, test} from 'vitest';
import {useScoped} from '@/ui/useScoped';

test('the previous handle is released before a new selection can acquire it', () => {
  const events: string[] = [];
  const {result, rerender, unmount} = renderHook(({id}) => useScoped(() => id ? Effect.acquireRelease(
    Effect.sync(() => {events.push('open ' + id); return id;}),
    name => Effect.sync(() => {events.push('close ' + name);}),
  ) : undefined, [id]), {initialProps:{id:'a'}});
  expect(result.current.current).toBe('a');
  rerender({id:'a'});
  rerender({id:'b'});
  expect(result.current.current).toBe('b');
  rerender({id:''});
  expect(result.current.current).toBeUndefined();
  unmount();
  expect(events).toEqual(['open a', 'close a', 'open b', 'close b']);
});
