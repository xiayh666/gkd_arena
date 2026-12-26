import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {SharedReads} from '../core/files';
import {fromPromise, run} from '../core/tasks';
import {downloads, type FileInfo} from './library';
import {localDevicePreviews} from './local-thumbnails';
import {hosted, peer} from './peer';
import type {FileStore} from './storage';

// Leave capacity for workspace commands. Readers of the same account and
// digest share one transfer, and a card leaving the queue consumes no slot.
const slots = Semaphore.makeUnsafe(2);
const stores = new WeakMap<FileStore, SharedReads<string, ArrayBuffer>>();

function readPreview(file: FileInfo, cache: FileStore) {
  return Effect.gen(function*() {
    const cached = yield* fromPromise(() => cache.get(file.sha256)).pipe(
      Effect.catch(() => Effect.succeed(undefined)),
    );
    if (cached?.size === file.size) {
      const data = yield* fromPromise(() => cached.arrayBuffer());
      if (bytesToHex(sha256(new Uint8Array(data))) === file.sha256) return data;
    }
    const data = yield* fromPromise(signal => peer.buffer(file.url, {
      signal, expected: file.size, hash: file.sha256,
    }));
    yield* Effect.ignore(fromPromise(() => cache.put(file.sha256, new Blob([data]))));
    return data;
  });
}

export function cardBytes(file: FileInfo, cache: FileStore, signal: AbortSignal) {
  let group = stores.get(cache);
  if (!group) stores.set(cache, group = new SharedReads());
  return run(group.read(file.sha256, slots.withPermits(1)(readPreview(file, cache))), signal);
}

// An uninstalled full model must never be fetched just to render its card.
export async function devicePreview(url: string, signal: AbortSignal) {
  const asset = downloads.asset(url);
  if (hosted) {
    if (asset?.preview) return cardBytes(asset.preview, downloads.previewCache, signal);
  } else {
    const name = url.split(/[?#]/)[0].split('/').pop();
    const local = localDevicePreviews['./device-previews/' + name];
    if (local) {
      const response = await fetch(local, {signal});
      if (response.ok) return response.arrayBuffer();
    }
  }
  if (asset && downloads.installed.has(asset.sha256)) return downloads.read(asset);
  return undefined;
}
