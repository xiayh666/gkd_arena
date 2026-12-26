import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {ViewResources} from '@/core/ViewResources';
import {consume, fromPromise} from '@/core/tasks';

test('only current models gate the first frame when a scene changes during loading', () => {
  const counts: number[] = [];
  const loads = new ViewResources<string>(consume, count => counts.push(count));
  const attach = vi.fn(), report = vi.fn(), aborted = vi.fn();
  const slow = fromPromise(signal => new Promise<string>(() => signal.addEventListener('abort', aborted)));
  loads.load('first', slow, attach, report);
  loads.load('second', slow, attach, report);
  expect(loads.ready).toBe(false);
  loads.load('first', Effect.succeed('new'), attach, report);
  expect(loads.ready).toBe(false);
  loads.drop('second');
  expect(loads.ready).toBe(true);
  expect(counts).toEqual([1, 2, 1, 2, 1, 0]);
  expect(attach).toHaveBeenCalledExactlyOnceWith('new');
  expect(aborted).toHaveBeenCalledTimes(2);
  expect(report).not.toHaveBeenCalled();
});

test('attach failures block the frame until the failed resource is replaced or removed', () => {
  const loads = new ViewResources<string>(consume);
  const report = vi.fn();
  loads.load('world', Effect.succeed('mesh'), () => { throw Error('bad mesh'); }, report);
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message:'bad mesh'}));
  expect(loads.ready).toBe(false);
  loads.load('world', Effect.succeed('fixed'), vi.fn(), report);
  expect(loads.ready).toBe(true);
  loads.load('robot', Effect.fail(Error('not installed')), vi.fn(), report);
  loads.load('world', Effect.never, vi.fn(), report);
  loads.clear();
  expect(loads.ready).toBe(true);
});
