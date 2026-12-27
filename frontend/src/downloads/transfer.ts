import * as Context from 'effect/Context';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {browserDownload} from '../core/browserDownload';
import {Notices} from '../core/notices';
import {fromPromise} from '../core/tasks';
import {PosterService} from './covers';
import {ResourceLink, routeLabels} from './connection';
import {ConnectionLost} from './peer';

export type SaveRequest = {
  name: string;
  filename: string;
  path: string;
  size: number;
  hash?: string;
  archive?: boolean;
};
export type SaveJob = {file: SaveRequest; done: number; speed: number; error?: string};

export class SaveDestination extends Context.Service<SaveDestination, {
  readonly save: (data: Blob, name: string) => Effect.Effect<void, Error>;
}>()('arena/SaveDestination') {}

export const browserDestination = Layer.succeed(SaveDestination, {
  save: (data, name) => Effect.asVoid(browserDownload(data, name, 60_000)),
});

export class InvalidArchive extends Data.TaggedError('InvalidArchive')<{readonly message: string}> {}

export const reconnect = Effect.fn('Downloads.reconnect')(function*(site: boolean) {
  const link = yield* ResourceLink;
  const posters = yield* PosterService;
  yield* (site ? link.retryDirect : link.connect);
  if (link.viaSite()) yield* link.json('/previews', {limit:2 * 1024 * 1024});
  yield* posters.refresh;
  const route = link.route();
  if (!route) return yield* Effect.fail(new ConnectionLost());
  return routeLabels(route).status;
});

export const saveResource = Effect.fn('Downloads.saveResource')(function*(
  file: SaveRequest, progress: (done: number) => void,
) {
  const link = yield* ResourceLink;
  const destination = yield* SaveDestination;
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
  yield* link.receive(file.path, chunk => {
    bytes += chunk.byteLength;
    batch.push(chunk);
    if (bytes >= 2 * 1024 * 1024) flush();
  }, {
    restart: () => { parts.length = 0; batch = []; bytes = 0; },
    progress,
    expected: file.archive ? undefined : file.size,
    hash: file.hash,
    limit: file.size + 16 * 1024 * 1024,
  });
  flush();
  const blob = new Blob(parts, {type:file.archive ? 'application/zip' : 'application/octet-stream'});
  if (file.archive) {
    // The store streams ZIP_STORE without a comment or Content-Length.
    const end = new DataView(yield* fromPromise(() => blob.slice(-22).arrayBuffer()));
    if (blob.size < file.size || end.byteLength !== 22 || end.getUint32(0, true) !== 0x06054b50)
      return yield* Effect.fail(new InvalidArchive({message:'压缩包不完整，请重试'}));
  }
  yield* destination.save(blob, file.filename);
});

// The dialog observes this foreground transfer. Unlike a persistent install,
// replacing the requested file must cancel the preceding transport immediately.
const makeSaves = Effect.gen(function*() {
  const notices = yield* Notices;
  const state = yield* SubscriptionRef.make<SaveJob | undefined>(undefined);
  const handle = yield* FiberHandle.make<void, never>();
  const startJob = yield* FiberHandle.runtime(handle)<ResourceLink | SaveDestination>();
  let sequence = 0;
  const cancel = Effect.gen(function*() {
    ++sequence;
    yield* SubscriptionRef.set(state, undefined);
    yield* FiberHandle.clear(handle);
  });
  const start = (file: SaveRequest) => Effect.gen(function*() {
    const owner = ++sequence;
    const initial = {file, done:0, speed:0};
    yield* SubscriptionRef.set(state, initial);
    if (owner !== sequence) return;
    let at = performance.now(), last = 0;
    function progress(done: number) {
      const now = performance.now();
      if (owner !== sequence || (last > 0 && done > 0 && now - at < 250)) return;
      const speed = last > 0 && done >= last ? Math.round((done - last) * 1000 / (now - at)) : 0;
      at = now;
      last = done;
      Effect.runSync(SubscriptionRef.set(state, {file, done, speed}));
    }
    startJob(Effect.matchEffect(saveResource(file, progress), {
      onSuccess: () => {
        if (owner !== sequence) return Effect.void;
        ++sequence;
        return Effect.andThen(SubscriptionRef.set(state, undefined),
          notices.post(file.name + ' 已校验，正在保存', 'success'));
      },
      onFailure: error => {
        if (owner !== sequence) return Effect.void;
        ++sequence;
        return SubscriptionRef.set(state, {...initial, error:error.message});
      },
    }));
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => { ++sequence; }));
  return {changes: SubscriptionRef.changes(state), snapshot: SubscriptionRef.get(state), start, cancel};
});

export class ResourceSaves extends Context.Service<ResourceSaves, Effect.Success<typeof makeSaves>>()('arena/ResourceSaves') {}
export const savesLayer = Layer.effect(ResourceSaves, makeSaves);
