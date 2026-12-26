import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { Pack } from './library';
import { peer } from './peer';

let active: { user: number; hash: string; controller: AbortController; promise: Promise<Pack[]> } | undefined;

async function getIndex(user: number, hash: string, signal: AbortSignal) {
  const key = 'arena-model-index-v1.' + user;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    /* Optional cache. */
  }
  if (!raw || bytesToHex(sha256(new TextEncoder().encode(raw))) !== hash) {
    const data = await peer.buffer('/browser-index', {
      hash, limit: 2 * 1024 * 1024, signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    });
    raw = new TextDecoder().decode(data);
    try {
      localStorage.setItem(key, raw);
    } catch {
      /* Keep using the verified in-memory copy. */
    }
  }
  const packs = JSON.parse(raw) as Pack[];
  if (
    !Array.isArray(packs) ||
    !packs.length ||
    packs.some(
      (pack) =>
        !Array.isArray(pack.files) ||
        pack.files.some(
          (f) =>
            !Number.isSafeInteger(f.size) ||
            f.size < 0 ||
            f.size > 1024 ** 3 ||
            !/^[0-9a-f]{64}$/.test(f.sha256) ||
            (f.preview !== undefined && (
              !f.preview ||
              !/^\/assets\/devices\/[a-zA-Z0-9_-]+\.glb$/.test(f.url) ||
              f.preview.url !== f.url.replace('/assets/devices/', '/device-previews/') ||
              !Number.isSafeInteger(f.preview.size) || f.preview.size < 20 || f.preview.size > 512 * 1024 ||
              !/^[0-9a-f]{64}$/.test(f.preview.sha256)
            )) ||
            !/^\/(assets|experiments\/obstacles-v2)\//.test(f.url),
        ),
    )
  )
    throw Error('网页资源清单无效，请联系管理员');
  return packs;
}

export function loadIndex(user: number, hash: string) {
  if (active?.user === user && active.hash === hash) return active.promise;
  const controller = new AbortController();
  const promise = getIndex(user, hash, controller.signal);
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
