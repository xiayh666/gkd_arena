import {expect, test, vi} from 'vitest';
import {sample} from '@/core/sampling';
import {fromPromise} from '@/core/tasks';

test('a stopped sample interrupts its body and ignores late replies', async () => {
  let signal!: AbortSignal;
  let finish!: (value: number) => void;
  const accept = vi.fn(), unavailable = vi.fn();
  const stop = sample<number>({
    read: fromPromise<number>(current => {
      signal = current;
      return new Promise(resolve => { finish = resolve; });
    }),
    accept, unavailable, timeout: 2000, interval: 100,
  });
  await vi.waitFor(() => expect(signal).toBeDefined());
  stop();
  finish(1);
  await vi.waitFor(() => expect(signal.aborted).toBe(true));
  expect(accept).not.toHaveBeenCalled();
  expect(unavailable).not.toHaveBeenCalled();
});
