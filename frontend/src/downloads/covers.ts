import * as Effect from 'effect/Effect';
import {attempt, fromPromise, run} from '../core/tasks';
import { useSyncExternalStore } from 'react';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { hosted, peer, type PeerConfig } from './peer';

type Covers = Readonly<Record<string, string>>;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const blank: Covers = {};
let current = blank;
let identity = '',
  pending: Promise<void> | undefined,
  controller: AbortController | undefined;
let retry: (() => Promise<void>) | undefined;

export function useCovers() {
  return useSyncExternalStore(subscribe, () => current);
}
export function coverName(url?: string) {
  if (!url) return undefined;
  return url
    .split(/[?#]/)[0]
    .split('/')
    .pop()
    ?.replace(/\.(?:glb|jpg|jpeg|png)$/i, '.webp');
}
export function posterURL(items: Covers, url?: string) {
  if (!hosted) return url;
  const name = coverName(url);
  return name ? items[name] : undefined;
}
function publish(value: Covers) {
  current = value;
  listeners.forEach((listener) => listener());
}
function readBundle(text: string, digest: string) {
  if (bytesToHex(sha256(new TextEncoder().encode(text))) !== digest) throw Error('封面需要重新同步');
  const decoded = JSON.parse(text);
  return Object.fromEntries(
    Object.entries(decoded).map(([name, data]) => [name, 'data:image/webp;base64,' + data]),
  );
}
export function prepareCovers(user: number, cfg: PeerConfig) {
  if (!hosted) return;
  const id = user + '-' + cfg.previews;
  if (identity === id) return;
  identity = id;
  controller?.abort();
  const active = controller = new AbortController();
  pending = undefined;
  publish(blank);
  retry = undefined;
  if (!cfg.previews) return;
  const key = 'arena-covers-v1.' + user;
  try {
    const raw = localStorage.getItem(key);
    if (raw) publish(readBundle(raw, cfg.previews));
  } catch {
    /* Storage can be disabled. The in-memory copy is still useful. */
  }
  const load = Effect.gen(function*() {
    const buf = yield* fromPromise(signal => peer.buffer('/previews', {
      hash: cfg.previews, limit: 2 * 1024 * 1024, signal,
    }));
    const raw = new TextDecoder().decode(buf);
    const next = yield* attempt(() => readBundle(raw, cfg.previews));
    // Bound decode concurrency. A single bad thumbnail need not block the others.
    yield* Effect.forEach(Object.values(next), src => Effect.ignore(fromPromise(() => {
      const img = new Image();
      img.src = src;
      return img.decode();
    })), {concurrency: 4, discard: true});
    publish(next);
    yield* Effect.ignore(attempt(() => localStorage.setItem(key, raw)));
  });
  retry = () => {
    if (current !== blank) return Promise.resolve();
    if (!pending) pending = run(load, active.signal).finally(() => {
      if (controller === active) pending = undefined;
    });
    return pending;
  };
  if (current === blank) void retry().catch(() => {});
}
export function retryCovers() {
  return retry?.() ?? Promise.resolve();
}
export function clearCovers() {
  controller?.abort();
  controller = undefined;
  pending = undefined;
  retry = undefined;
  identity = '';
  publish(blank);
}

// Retry missing covers on the next successful direct connection. A failed
// preview must never block cached models or trigger an HTTP image request.
peer.subscribe(() => {
  if (peer.snapshot() === 'connected') void retryCovers().catch(() => {});
});
