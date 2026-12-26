import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {contract, InvalidResponse, list} from '../core/contract';
import {attempt, fromPromise, run, withDeadline} from '../core/tasks';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { Pack } from './library';
import { peer } from './peer';

let active: { user: number; hash: string; controller: AbortController; promise: Promise<Pack[]> } | undefined;

function getIndex(user: number, hash: string) {
  return Effect.gen(function*() {
    const key = 'arena-model-index-v1.' + user;
    const cached = yield* attempt(() => localStorage.getItem(key)).pipe(Effect.catch(() => Effect.succeed(null)));
    if (cached && bytesToHex(sha256(new TextEncoder().encode(cached))) === hash)
      return yield* parseIndex(cached);
    const data = yield* withDeadline(fromPromise(signal => peer.buffer('/browser-index', {
      hash, limit: 2 * 1024 * 1024, signal,
    })), 12000);
    const raw = new TextDecoder().decode(data);
    const packs = yield* parseIndex(raw);
    yield* Effect.ignore(attempt(() => localStorage.setItem(key, raw)));
    return packs;
  });
}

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

export function loadIndex(user: number, hash: string) {
  if (active?.user === user && active.hash === hash) return active.promise;
  cancelIndex();
  const controller = new AbortController();
  const promise = run(getIndex(user, hash), controller.signal);
  active = { user, hash, controller, promise };
  void promise.catch(() => {
    if (active?.promise === promise) active = undefined;
  });
  return promise;
}

export function cancelIndex() {
  active?.controller.abort();
  active = undefined;
}
