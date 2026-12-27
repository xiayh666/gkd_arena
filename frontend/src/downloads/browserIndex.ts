import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as Layer from 'effect/Layer';
import * as S from 'effect/Schema';
import {contract, InvalidResponse, list} from '../core/contract';
import {attempt, withDeadline} from '../core/tasks';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { Pack } from './library';
import {ResourceLink, type Connection} from './connection';

type IndexStorage = Pick<Storage, 'getItem' | 'setItem'>;
type Reading = {user: number; hash: string; fiber: Fiber.Fiber<Pack[], Error>};
const cache: IndexStorage = {
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
};

const getIndex = Effect.fn('Downloads.manifest')(function*(
  link: Pick<Connection, 'connect' | 'bytes'>, storage: IndexStorage, user: number, hash: string,
) {
  const key = 'arena-model-index-v1.' + user;
  const cached = yield* attempt(() => storage.getItem(key)).pipe(Effect.catch(() => Effect.succeed(null)));
  if (cached && bytesToHex(sha256(new TextEncoder().encode(cached))) === hash)
    return yield* parseIndex(cached);
  // Join the account's bounded negotiation only on a cache miss. The read
  // keeps its full deadline even if direct discovery ends in site fallback.
  yield* link.connect;
  const data = yield* withDeadline(link.bytes('/browser-index', {hash, limit: 2 * 1024 * 1024}), 12_000);
  const raw = new TextDecoder().decode(data);
  const packs = yield* parseIndex(raw);
  yield* Effect.ignore(attempt(() => storage.setItem(key, raw)));
  return packs;
});

const digest = S.String.check(S.isPattern(/^[0-9a-f]{64}$/));
const file = S.Struct({
  url: S.String.check(S.isPattern(/^\/(assets|experiments\/obstacles-v2)\//)),
  size: S.Int.check(S.isBetween({minimum:0, maximum:1024 ** 3})),
  sha256: digest,
  preview: S.optional(S.Struct({
    url: S.String,
    size: S.Int.check(S.isBetween({minimum:20, maximum:512 * 1024})),
    sha256: digest,
  })),
});
const asset = file.check(S.makeFilter<typeof file.Type>(f => !f.preview || (
  /^\/assets\/devices\/[a-zA-Z0-9_-]+\.glb$/.test(f.url) &&
  f.preview.url === f.url.replace('/assets/devices/', '/device-previews/')
)));
const pack = S.Struct({
  id: S.NonEmptyString, name: S.String, category: S.String, version: S.String, files: list(asset),
});
const message = '网页资源清单无效，请联系管理员';
const index = contract<Pack[]>(list(pack).check(S.isMinLength(1)), message);
function parseIndex(raw: string) {
  return attempt((): unknown => JSON.parse(raw)).pipe(
    Effect.mapError(() => new InvalidResponse({message})),
    Effect.flatMap(index),
  );
}

// The session prefetch and the first workspace render join one verified read.
// A canceled view leaves the shared read intact. Only an account/version
// change, explicit retry or session teardown retires its owning request.
function makeIndex(storage: IndexStorage) {
  return Effect.gen(function*() {
    const link = yield* ResourceLink;
    const start = yield* FiberHandle.makeRuntime<never, Error, Pack[]>();
    let active: Reading | undefined;
    function cancel() {
      const previous = active;
      active = undefined;
      previous?.fiber.interruptUnsafe();
    }
    // A completed fiber still contains the authenticated manifest.
    yield* Effect.addFinalizer(() => Effect.sync(cancel));
    const read = Effect.fn('Downloads.index')(function*(user: number, hash: string) {
      if (active?.user === user && active.hash === hash) return yield* Fiber.join(active.fiber);
      const fiber = start(getIndex(link, storage, user, hash));
      active = {user, hash, fiber};
      fiber.addObserver(exit => {
        if (exit._tag === 'Failure' && active?.fiber === fiber) active = undefined;
      });
      return yield* Fiber.join(fiber);
    });
    return {read, cancel};
  });
}

export class BrowserIndex extends Context.Service<BrowserIndex, Effect.Success<ReturnType<typeof makeIndex>>>()('arena/BrowserIndex') {}
export const indexLayer = (storage: IndexStorage = cache) => Layer.effect(BrowserIndex, makeIndex(storage));
