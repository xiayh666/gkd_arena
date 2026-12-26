import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {createPosters} from '@/downloads/covers';
import {fromPromise} from '@/core/tasks';

function bundle(name: string) {
  const raw = JSON.stringify({[name]:'aW1hZ2U='});
  const bytes = new TextEncoder().encode(raw);
  return {bytes:bytes.buffer, raw, config:{stun:'', previews:bytesToHex(sha256(bytes))}};
}

test('an account change cancels the old cover read without leaking a late reply into the cache', () =>
  Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const old = bundle('old.webp'), next = bundle('new.webp');
    let signal!: AbortSignal;
    let finish!: (result: ArrayBuffer) => void;
    const write = vi.fn(), unsubscribe = vi.fn();
    const bytes = vi.fn(() => Effect.succeed(next.bytes) as Effect.Effect<ArrayBuffer, Error>);
    bytes.mockImplementationOnce(() => fromPromise(abort => {
      signal = abort;
      return new Promise<ArrayBuffer>(resolve => { finish = resolve; });
    }));
    const posters = yield* createPosters({bytes, snapshot:() => 'connected', subscribe:() => unsubscribe}, {
      read:() => null, write, decode:async () => {},
    });
    yield* posters.prepare(1, old.config);
    yield* posters.prepare(2, next.config);
    expect(signal.aborted).toBe(true);
    finish(old.bytes);
    yield* posters.refresh;
    expect(posters.snapshot()).toEqual({'new.webp':'data:image/webp;base64,aW1hZ2U='});
    expect(write).toHaveBeenCalledExactlyOnceWith('arena-covers-v1.2', next.raw);
    expect(unsubscribe).toHaveBeenCalledTimes(2);
    posters.clear();
    expect(posters.snapshot()).toEqual({});
  }))));

test('a verified account cache renders synchronously and never starts a transfer', () =>
  Effect.runSync(Effect.scoped(Effect.gen(function*() {
    const cover = bundle('motor.webp');
    const bytes = vi.fn(() => Effect.fail(Error('offline')));
    const subscribe = vi.fn(() => vi.fn());
    const posters = yield* createPosters({bytes, snapshot:() => 'idle', subscribe}, {
      read:() => cover.raw, write:vi.fn(), decode:async () => {},
    });
    yield* posters.prepare(7, cover.config);
    expect(posters.snapshot()['motor.webp']).toMatch(/^data:image/);
    expect(bytes).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  }))));

test('one reconnect retries a failed cover read and teardown interrupts the shared transfer', async () => {
  const cover = bundle('motor.webp');
  let connected!: () => void;
  let signal!: AbortSignal;
  const unsubscribe = vi.fn();
  const bytes = vi.fn(() => fromPromise(abort => {
    signal = abort;
    return new Promise<ArrayBuffer>(() => {});
  }));
  bytes.mockImplementationOnce(() => Effect.fail(Error('offline')));
  const posters = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const posters = yield* createPosters({
      bytes, snapshot:() => 'connected', subscribe:fn => { connected = fn; return unsubscribe; },
    }, {read:() => null, write:vi.fn(), decode:async () => {}});
    yield* posters.prepare(7, cover.config);
    expect(bytes).toHaveBeenCalledOnce();
    connected();
    connected();
    expect(bytes).toHaveBeenCalledTimes(2);
    expect(signal.aborted).toBe(false);
    return posters;
  })));
  expect(signal.aborted).toBe(true);
  expect(unsubscribe).toHaveBeenCalledOnce();
  connected();
  expect(bytes).toHaveBeenCalledTimes(2);
  expect(posters.snapshot()).toEqual({});
});
