import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as S from 'effect/Schema';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {attempt, fromPromise} from '../core/tasks';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {hosted, type PeerConfig} from './peer';
import type {Connection} from './connection';

type Covers = Readonly<Record<string, string>>;
const blank: Covers = {};
export function coverName(url?: string) {
  if (!url) return undefined;
  return url.split(/[?#]/)[0].split('/').pop()?.replace(/\.(?:glb|jpg|jpeg|png)$/i, '.webp');
}
export function posterURL(items: Covers, url?: string) {
  if (!hosted) return url;
  const name = coverName(url);
  return name ? items[name] : undefined;
}

const isBundle = S.is(S.Record(S.String, S.String));
function readBundle(text: string, digest: string): Covers {
  if (bytesToHex(sha256(new TextEncoder().encode(text))) !== digest) throw Error('封面需要重新同步');
  const decoded: unknown = JSON.parse(text);
  if (!isBundle(decoded)) throw Error('封面清单无效');
  return Object.fromEntries(Object.entries(decoded).map(([name, data]) => [name, 'data:image/webp;base64,' + data]));
}

export type CoverHost = {
  readonly read: (key: string) => string | null;
  readonly write: (key: string, raw: string) => void;
  readonly decode: (src: string) => Promise<void>;
};
const browserHost: CoverHost = {
  read: key => localStorage.getItem(key),
  write: (key, raw) => localStorage.setItem(key, raw),
  decode(src) {
    const image = new Image();
    image.src = src;
    return image.decode();
  },
};

interface CoverRequest {
  readonly id: string;
  readonly load: Effect.Effect<void, Error>;
  pending?: Fiber.Fiber<void, Error>;
  unsubscribe?: () => void;
}

export function createPosters(link: Pick<Connection, 'bytes' | 'snapshot' | 'subscribe'>, host: CoverHost = browserHost) {
  return Effect.gen(function*() {
    const state = yield* SubscriptionRef.make(blank);
    const snapshot = () => SubscriptionRef.getUnsafe(state);
    const start = yield* FiberHandle.makeRuntime<never, Error, void>();
    let active: CoverRequest | undefined;
    let closed = false;
    const clear = () => {
      const previous = active;
      active = undefined;
      previous?.unsubscribe?.();
      previous?.pending?.interruptUnsafe();
      if (snapshot() !== blank) Effect.runSync(SubscriptionRef.set(state, blank));
    };
    yield* Effect.addFinalizer(() => Effect.sync(() => {
      closed = true;
      clear();
    }));

    // Reconnection and explicit refresh join the account prefetch. Only a
    // failed attempt stays subscribed, so another connection can retry it.
    function read(request: CoverRequest) {
      if (active !== request || snapshot() !== blank) return;
      if (request.pending) return request.pending;
      const fiber = request.pending = start(request.load);
      fiber.addObserver(exit => {
        request.pending = undefined;
        if (exit._tag === 'Success' && active === request) {
          request.unsubscribe?.();
          request.unsubscribe = undefined;
        }
      });
      return fiber;
    }
    const refresh = Effect.suspend(() => {
      const fiber = active && read(active);
      return fiber ? Fiber.join(fiber) : Effect.void;
    });

    const prepare = Effect.fn('Downloads.covers')(function*(user: number, cfg: PeerConfig) {
      if (closed) return;
      const id = user + '-' + cfg.previews;
      if (active?.id === id) return;
      clear();
      if (!cfg.previews) return;
      const key = 'arena-covers-v1.' + user;
      const load = Effect.gen(function*() {
        const data = yield* link.bytes('/previews', {hash:cfg.previews, limit:2 * 1024 * 1024});
        const raw = new TextDecoder().decode(data);
        const next = yield* attempt(() => readBundle(raw, cfg.previews));
        yield* Effect.forEach(Object.values(next), src => Effect.ignore(fromPromise(() => host.decode(src))),
          {concurrency:4, discard:true});
        if (active !== request) return;
        yield* SubscriptionRef.set(state, next);
        yield* Effect.ignore(attempt(() => host.write(key, raw)));
      });
      const request: CoverRequest = {id, load};
      active = request;
      // A stale bundle or disabled storage is a cache miss.
      const cached = yield* attempt(() => {
        const raw = host.read(key);
        return raw ? readBundle(raw, cfg.previews) : undefined;
      }).pipe(Effect.catch(() => Effect.succeed(undefined)));
      if (active !== request) return;
      if (cached) return yield* SubscriptionRef.set(state, cached);
      request.unsubscribe = link.subscribe(() => {
        if (link.snapshot() === 'connected') read(request);
      });
      read(request);
    });
    return {prepare, clear, refresh, snapshot, changes:SubscriptionRef.changes(state)};
  });
}

export class PosterService extends Context.Service<PosterService, Effect.Success<ReturnType<typeof createPosters>>>()('arena/Posters') {}
