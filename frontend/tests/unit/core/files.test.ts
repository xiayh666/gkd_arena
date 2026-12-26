import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {SharedReads, withFileLock} from '@/core/files';
import {transaction} from '@/core/indexeddb';
import {fromPromise, run} from '@/core/tasks';

test('a Web Lock covers asynchronous work and cleanup and returns the resolved value', async () => {
  const order: string[] = [];
  const request = vi.fn(async (name: string, {signal}: LockOptions, use: () => Promise<unknown>) => {
    expect(name).toBe('preview');
    expect(signal?.aborted).toBe(false);
    order.push('lock');
    try { return await use(); }
    finally { order.push('unlock'); }
  });
  vi.stubGlobal('navigator', {locks: {request}});
  try {
    const source = Effect.ensuring(fromPromise(async () => {
      order.push('write');
      return 42;
    }), Effect.sync(() => order.push('close')));
    await expect(run(withFileLock('preview', source))).resolves.toBe(42);
    expect(order).toEqual(['lock', 'write', 'close', 'unlock']);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('the last departing reader cancels a shared source and the next read starts fresh', async () => {
  const shared = new SharedReads<string, number>();
  const aborted = vi.fn();
  const read = vi.fn((signal: AbortSignal) => new Promise<number>(() => {
    signal.addEventListener('abort', aborted);
  }));
  const a = new AbortController(), b = new AbortController();
  const first = run(shared.read('a', fromPromise(read)), a.signal);
  const second = run(shared.read('a', fromPromise(read)), b.signal);
  expect(read).toHaveBeenCalledOnce();
  a.abort();
  await expect(first).rejects.toMatchObject({name:'AbortError'});
  expect(aborted).not.toHaveBeenCalled();
  b.abort();
  await expect(second).rejects.toMatchObject({name:'AbortError'});
  expect(aborted).toHaveBeenCalledOnce();
  await expect(run(shared.read('a', Effect.succeed(42)))).resolves.toBe(42);
});

test('a retained read shares successes, forgets failures and honors its owner lifetime', async () => {
  const shared = new SharedReads<string, string>('success');
  let calls = 0;
  const read = shared.read('robot', Effect.suspend(() =>
    ++calls === 1 ? Effect.fail(Error('offline')) : Effect.succeed('model-' + calls)));
  await expect(run(read)).rejects.toThrow('offline');
  expect(await run(read)).toBe('model-2');
  expect(await run(read)).toBe('model-2');
  shared.clear();
  expect(await run(read)).toBe('model-3');
});

test('a transaction that rolls back after a successful request is still a failure', async () => {
  const tx = {objectStore: vi.fn(), onabort: () => {}, error: new DOMException('full', 'QuotaExceededError')};
  const db = {transaction: () => tx} as unknown as IDBDatabase;
  const action = () => ({result: 'ok'} as IDBRequest<string>);
  const result = run(transaction(db, 'files', 'readwrite', action, error => error!));
  tx.onabort();
  await expect(result).rejects.toMatchObject({name:'QuotaExceededError'});
});
