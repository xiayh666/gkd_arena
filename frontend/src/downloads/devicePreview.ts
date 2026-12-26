import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { downloads, type FileInfo } from './library';
import { localDevicePreviews } from './local-thumbnails';
import { abortable, hosted, peer } from './peer';
import type { FileStore } from './storage';

// Limit card traffic so downloads and workspace requests have channels left.
// A card which scrolled out of view before reaching the queue uses no channel.
const slots = [Promise.resolve(), Promise.resolve()];
let cursor = 0;
const active = new Map<string, { promise: Promise<ArrayBuffer>; controller: AbortController; users: number }>();

async function readPreview(file: FileInfo, cache: FileStore, signal: AbortSignal) {
  signal.throwIfAborted();
  const cached = await cache.get(file.sha256).catch(() => undefined);
  if (cached?.size === file.size) {
    const data = await cached.arrayBuffer();
    if (bytesToHex(sha256(new Uint8Array(data))) === file.sha256) return data;
  }
  signal.throwIfAborted();
  const data = await peer.buffer(file.url, {
    signal, expected: file.size, hash: file.sha256,
  });
  signal.throwIfAborted();
  await cache.put(file.sha256, new Blob([data])).catch(() => undefined);
  return data;
}

export async function cardBytes(file: FileInfo, cache: FileStore, signal: AbortSignal) {
  signal.throwIfAborted();
  const hash = file.sha256;
  let job = active.get(hash);
  if (!job || job.controller.signal.aborted) {
    const controller = new AbortController();
    const slot = cursor++ % slots.length;
    const promise = slots[slot].then(() => readPreview(file, cache, controller.signal));
    slots[slot] = promise.then(() => {}, () => {});
    job = { controller, promise, users: 0 };
    active.set(hash, job);
  }
  job.users++;
  try {
    return await abortable(job.promise, signal);
  } finally {
    if (--job.users === 0) {
      job.controller.abort();
      if (active.get(hash) === job) active.delete(hash);
    }
  }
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
      const response = await fetch(local, { signal });
      if (response.ok) return response.arrayBuffer();
    }
  }
  if (asset && downloads.installed.has(asset.sha256)) return downloads.read(asset);
  return undefined;
}
