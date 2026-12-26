import * as Effect from 'effect/Effect';
import {afterEach, expect, test, vi} from 'vitest';
import {lifetime} from '@/core/lifetime';
import {fromPromise} from '@/core/tasks';
import {openBench, type Bench} from '@/teaching/bench';

afterEach(() => vi.useRealTimers());

test('the bench stays passive until confirmation and a late response cannot restart a stopped heartbeat', async () => {
  vi.useFakeTimers();
  const paths: string[] = [];
  let resolve!: () => void, bench!: Bench;
  const result = {success: vi.fn(), failure: vi.fn()};
  const close = lifetime(Effect.gen(function*() {
    bench = yield* openBench(path => {
      paths.push(path);
      if (path === '/control') return fromPromise(() => new Promise<void>(done => { resolve = done; }));
      return Effect.void;
    }, {busy:vi.fn(), lost:vi.fn()});
  }));
  try {
    await vi.advanceTimersByTimeAsync(300);
    expect(paths).toEqual([]);
    bench.control('home', result);
    bench.control('home', result);
    await vi.advanceTimersByTimeAsync(300);
    expect(paths).toEqual(['/control']);
    bench.disable({failure:vi.fn()});
    resolve();
    await vi.advanceTimersByTimeAsync(450);
    expect(paths).toEqual(['/control', '/stop']);
    expect(result.success).not.toHaveBeenCalled();
  } finally {
    close();
  }
});

test('acknowledged commands keep the existing 150 ms cadence until the first heartbeat failure', async () => {
  vi.useFakeTimers();
  const lost = vi.fn();
  const paths: string[] = [];
  const close = lifetime(Effect.gen(function*() {
    const bench = yield* openBench(path => {
      paths.push(path);
      return paths.length === 3 ? Effect.fail(Error('offline')) : Effect.void;
    }, {busy:vi.fn(), lost});
    bench.control('home', {failure:vi.fn()});
  }));
  try {
    await vi.advanceTimersByTimeAsync(149);
    expect(paths).toEqual(['/control']);
    await vi.advanceTimersByTimeAsync(1);
    expect(paths).toEqual(['/control', '/heartbeat']);
    await vi.advanceTimersByTimeAsync(600);
    expect(paths).toEqual(['/control', '/heartbeat', '/heartbeat']);
    expect(lost).toHaveBeenCalledOnce();
  } finally {
    close();
  }
});
