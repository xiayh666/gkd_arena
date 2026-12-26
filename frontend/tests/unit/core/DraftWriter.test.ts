import {expect, test, vi} from 'vitest';
import {DraftWriter} from '@/core/DraftWriter';
import {fromPromise} from '@/core/tasks';

test('leaving during a write flushes the latest draft with the acknowledged revision once', async () => {
  const writer = new DraftWriter();
  const revisions: string[] = [];
  let revision = 'one', done!: (value:string) => void;
  const flush = () => revisions.push(revision);
  const settled = vi.fn();
  writer.save({
    task:fromPromise(() => new Promise<string>(resolve => { done = resolve; })),
    success: value => { revision = value; }, failure:vi.fn(), settled,
  });
  writer.leave(flush);
  writer.leave(flush);
  expect(revisions).toEqual([]);
  done('two');
  await vi.waitFor(() => expect(revisions).toEqual(['two']));
  expect(settled).toHaveBeenCalledOnce();
  expect(writer.busy).toBe(false);
});

test('a failed revision never drains subsequent edits automatically', async () => {
  const writer = new DraftWriter();
  const flush = vi.fn(), failure = vi.fn();
  let fail!: (error: Error) => void;
  writer.save({
    task:fromPromise(() => new Promise<void>((_, reject) => { fail = reject; })),
    success:vi.fn(), failure, settled:vi.fn(),
  });
  writer.leave(flush);
  fail(Error('revision conflict'));
  await vi.waitFor(() => expect(failure).toHaveBeenCalledOnce());
  expect(flush).not.toHaveBeenCalled();
  expect(writer.busy).toBe(false);
});

test('disposing the previous debounce never cancels its replacement', async () => {
  const writer = new DraftWriter();
  const old = vi.fn(), latest = vi.fn();
  const cancel = writer.schedule(10_000, old);
  writer.schedule(1, latest);
  cancel();
  await vi.waitFor(() => expect(latest).toHaveBeenCalledOnce());
  expect(old).not.toHaveBeenCalled();
});
