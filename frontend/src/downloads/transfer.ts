import * as Effect from 'effect/Effect';
import {browserDownload} from '../core/browserDownload';
import {fromPromise} from '../core/tasks';
import {retryCovers} from './covers';
import {peer} from './peer';

export type SaveRequest = {
  name: string;
  filename: string;
  path: string;
  size: number;
  hash?: string;
  archive?: boolean;
};
export type SaveJob = { file: SaveRequest; done: number; speed: number; error?: string };

export const reconnect = Effect.fn('Downloads.reconnect')(function*(site: boolean) {
  yield* fromPromise(() => site ? peer.retryDirect() : peer.connect());
  if (peer.viaSite()) yield* fromPromise(signal => peer.json('/previews', {limit: 2 * 1024 * 1024, signal}));
  yield* fromPromise(retryCovers);
  return peer.viaSite() ? '已通过网站连接' : peer.viaTailscale() ? '已连接一体机 · Tailscale' : '已直连一体机';
});

async function receive(file: SaveRequest, signal: AbortSignal, progress: (bytes: number) => void) {
  // Coalesce small SCTP frames. The browser can spool completed Blobs to disk
  // without allocating an additional ArrayBuffer the size of a complete ZIP.
  const parts: Blob[] = [];
  let batch: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  function flush() {
    if (batch.length) parts.push(new Blob(batch));
    batch = [];
    bytes = 0;
  }
  await peer.receive(
    file.path,
    (chunk) => {
      bytes += chunk.byteLength;
      batch.push(chunk);
      if (bytes >= 2 * 1024 * 1024) flush();
    },
    {
      signal,
      restart: () => { parts.length = 0; batch = []; bytes = 0; },
      progress,
      expected: file.archive ? undefined : file.size,
      hash: file.hash,
      limit: file.size + 16 * 1024 * 1024,
    },
  );
  flush();
  const blob = new Blob(parts, { type: file.archive ? 'application/zip' : 'application/octet-stream' });
  if (file.archive) {
    // The store streams ZIP_STORE without a comment or Content-Length. Reject
    // an incomplete archive even if the upstream connection ended cleanly.
    const end = new DataView(await blob.slice(-22).arrayBuffer());
    if (blob.size < file.size || end.byteLength !== 22 || end.getUint32(0, true) !== 0x06054b50)
      throw Error('压缩包不完整，请重试');
  }
  signal.throwIfAborted();
  return blob;
}

export const saveResource = Effect.fn('Downloads.saveResource')(function*(file: SaveRequest, publish: (job: SaveJob) => void) {
  let at = performance.now(), last = 0;
  const blob = yield* fromPromise(signal => receive(file, signal, done => {
    const now = performance.now();
    if (signal.aborted || (last > 0 && done > 0 && now - at < 250)) return;
    const speed = last > 0 && done >= last ? Math.round(((done - last) * 1000) / (now - at)) : 0;
    at = now;
    last = done;
    publish({file, done, speed});
  }));
  yield* browserDownload(blob, file.filename, 60000);
});
