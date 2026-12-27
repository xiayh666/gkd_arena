import * as Context from 'effect/Context';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as FiberMap from 'effect/FiberMap';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';
import type * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {fromPromise, withDeadline} from '../core/tasks';
import {subscribe} from '../core/lifetime';
import {task} from '../core/preparation';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {SharedReads, withFileLock} from '../core/files';
import {hosted} from './peer';
import {ResourceLink, type Connection} from './connection';
import {BrowserFiles, type FileStore} from './storage';

export type FileInfo = {url: string; size: number; sha256: string};
export type Asset = FileInfo & {preview?: FileInfo};
export type Pack = {id: string; name: string; category: string; version: string; files: Asset[]};
export type Job = {state: 'queued' | 'downloading' | 'verifying' | 'failed'; done: number; speed?: number; error?: string};
declare const __ARENA_FILE_CATALOG__: Pack[];

export interface DownloadSnapshot {
  readonly packs: Pack[];
  readonly installed: ReadonlySet<string>;
  readonly jobs: ReadonlyMap<string, Job>;
  readonly persistent: boolean;
  readonly offerPersistence: boolean;
  readonly enabled: boolean;
  readonly checking: boolean;
  readonly error: string;
}

function initialSnapshot(packs: Pack[], checking: boolean): DownloadSnapshot {
  return {packs, installed:new Set(), jobs:new Map(), enabled:false, persistent:false, offerPersistence:false, checking, error:''};
}

export class LocalAssetError extends Data.TaggedError('LocalAssetError')<{
  readonly reason: 'missing' | 'integrity' | 'unavailable';
  readonly message: string;
}> {}

export function unique(files: Asset[]) {
  return [...new Map(files.map(file => [file.sha256, file])).values()];
}

export function bytes(files: Asset[]) {
  return unique(files).reduce((total, file) => total + file.size, 0);
}

export function formatSize(n: number) {
  if (n < 1024) return n + ' B';
  const index = n >= 1024 ** 3 ? 3 : n >= 1024 ** 2 ? 2 : 1;
  return Number((n / 1024 ** index).toFixed(1)) + [' B', ' KB', ' MB', ' GB'][index];
}

function localPath(url: string) {
  const value = new URL(url, window.location.href);
  return value.origin === window.location.origin ? value.pathname : '';
}

function failure(error: unknown) {
  if (error instanceof DOMException && error.name === 'QuotaExceededError')
    return '本机存储空间不足，请移除不再使用的资源后重试';
  return error instanceof Error ? error.message : '下载失败，请检查网络后重试';
}

type Transfer = (item: Asset, signal: AbortSignal, progress: (n: number) => void) => Promise<ArrayBuffer>;

async function transfer(item: Asset, signal: AbortSignal, progress: (n: number) => void) {
  const options = {signal, cache: 'no-store' as const, credentials: 'same-origin' as const};
  if (!globalThis.crypto?.subtle) throw Error('请通过 HTTPS 或本机地址打开 Arena 以校验资源');
  let response = await fetch(item.url, options);
  if (response.status === 404 || response.headers.get('content-type')?.startsWith('text/html')) {
    await response.body?.cancel();
    // A thin Compose installation can stream an optional preview from the store.
    response = await fetch('/api/v1/resources/objects/' + item.sha256, options);
  }
  if (response.status !== 200 || !response.body || response.headers.get('content-type')?.startsWith('text/html'))
    throw new LocalAssetError({reason:'unavailable', message:'资源暂不可用，请检查资源服务后重试'});
  const data = new Uint8Array(item.size);
  const reader = response.body.getReader();
  let offset = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    if (offset + value.length > data.length) {
      await reader.cancel();
      throw new LocalAssetError({reason:'integrity', message:'文件大小与发布清单不一致'});
    }
    data.set(value, offset);
    offset += value.length;
    progress(offset);
  }
  if (offset !== item.size) throw new LocalAssetError({reason:'integrity', message:'下载中断，文件不完整'});
  return data.buffer;
}

async function digest(data: ArrayBuffer) {
  if (!globalThis.crypto?.subtle) throw Error('请通过 HTTPS 或本机地址打开 Arena 以校验资源');
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join('');
}

function readPreview(file: FileInfo, cache: FileStore, link: Connection) {
  return Effect.gen(function*() {
    const cached = yield* fromPromise(() => cache.get(file.sha256)).pipe(
      Effect.catch(() => Effect.succeed(undefined)),
    );
    if (cached?.size === file.size) {
      const data = yield* fromPromise(() => cached.arrayBuffer());
      if (bytesToHex(sha256(new Uint8Array(data))) === file.sha256) return data;
    }
    const data = yield* link.bytes(file.url, {expected:file.size, hash:file.sha256});
    yield* Effect.ignore(fromPromise(() => cache.put(file.sha256, new Blob([data]))));
    return data;
  });
}

const workers = Effect.gen(function*() {
  const jobs = yield* FiberMap.make<string, void, never>();
  const scans = yield* FiberHandle.make<void, never>();
  return {
    jobs, scans, queue:yield* Semaphore.make(1),
    // Leave connection capacity for commands. Each workspace, including a
    // remount sharing its parent peer, owns its own set of preview readers.
    previews:new SharedReads<string, ArrayBuffer>(), cards:yield* Semaphore.make(2),
    submit: yield* FiberMap.runtime(jobs)(),
    inventory: yield* FiberHandle.runtime(scans)(),
  };
});

export interface DownloadStorage {
  readonly files: (name: string) => FileStore;
  readonly persistence?: () => Partial<Pick<StorageManager, 'persisted' | 'persist' | 'estimate'>> | undefined;
  readonly watch: (name: string, changed: () => void) => {postMessage(value: string): void; close(): void} | undefined;
}
const browserStorage: DownloadStorage = {
  files: name => new BrowserFiles(name),
  persistence: () => globalThis.navigator?.storage,
  watch(name, changed) {
    try {
      const channel = new BroadcastChannel(name);
      channel.onmessage = changed;
      return channel;
    } catch {
      // Private windows may allow IndexedDB but disallow broadcast channels.
      return undefined;
    }
  },
};

// A workspace owns its queue. Leaving a view keeps explicit downloads alive.
// Releasing the workspace retires the queue, including outstanding inventory.
class DownloadLibrary {
  readonly changes: Stream.Stream<DownloadSnapshot>;
  private index = new Map<string, Asset>();
  private readonly reservations = new Map<string, symbol>();
  private channel?: ReturnType<DownloadStorage['watch']>;
  private checkedPersistence = false;
  private persistenceRevision = 0;
  private mutations = 0;
  private manifest?: {user: number; digest: string};
  private staged?: {digest: string; packs: Pack[]};
  private pins = 0;
  private closed = false;
  private files: FileStore;
  private previewCache: FileStore;

  constructor(
    private readonly state: SubscriptionRef.SubscriptionRef<DownloadSnapshot>,
    private readonly work: Effect.Success<typeof workers>,
    private readonly link: Connection,
    private readonly storage: DownloadStorage,
    private readonly download?: Transfer,
  ) {
    this.changes = SubscriptionRef.changes(state);
    this.indexFiles(this.packs);
    this.files = storage.files('arena-preview-files');
    this.previewCache = storage.files('arena-card-models');
  }

  snapshot = () => SubscriptionRef.getUnsafe(this.state);
  get persistence() {
    try { return this.storage.persistence?.(); } catch { return undefined; }
  }
  get persistent() { return this.snapshot().persistent; }
  readonly persisted = Effect.suspend(() => {
    const revision = this.persistenceRevision;
    return fromPromise(() => this.persistence?.persisted?.() ?? Promise.resolve(false)).pipe(
      Effect.map(granted => {
        if (revision !== this.persistenceRevision) return this.persistent;
        this.publish(granted ? {persistent:true, offerPersistence:false} : {persistent:false});
        return granted;
      }),
    );
  });
  readonly persist = Effect.suspend(() => {
    if (this.closed) return Effect.interrupt;
    // A manual request is already the user's answer for this tab. A late
    // automatic check must never reopen the first-download prompt.
    this.dismissPersistence();
    const revision = this.persistenceRevision;
    return fromPromise(() => this.persistence?.persist?.() ?? Promise.resolve(false)).pipe(
      Effect.tap(granted => Effect.sync(() => {
        if (revision !== this.persistenceRevision) return;
        this.persistenceRevision++;
        this.publish({persistent:granted, offerPersistence:false});
      })),
    );
  });
  get offerPersistence() { return this.snapshot().offerPersistence; }
  dismissPersistence() {
    this.checkedPersistence = true;
    this.persistenceRevision++;
    this.publish({offerPersistence:false});
    try { sessionStorage.setItem('arena.storage-prompt.seen', '1'); } catch { /* This visit stays in memory. */ }
  }
  private async checkPersistence() {
    if (this.checkedPersistence) return;
    this.checkedPersistence = true;
    try { if (sessionStorage.getItem('arena.storage-prompt.seen')) return; } catch { /* Storage may be restricted. */ }
    try {
      const storage = this.persistence;
      if (!storage?.persist || !storage.persisted) return;
      const revision = this.persistenceRevision;
      const granted = await storage.persisted();
      if (revision === this.persistenceRevision && !this.persistent)
        this.publish({persistent:granted, offerPersistence:!granted});
    } catch { /* Unsupported permission queries must not interrupt a transfer. */ }
  }
  get enabled() { return this.snapshot().enabled; }
  get checking() { return this.snapshot().checking; }
  get error() { return this.snapshot().error; }
  get packs() { return this.snapshot().packs; }
  get installed() { return this.snapshot().installed; }
  get jobs() { return this.snapshot().jobs; }

  // Browser readers must see the first manifest synchronously. Only publish
  // immutable snapshots and never hold the SubscriptionRef lock across I/O.
  private publish(patch: Partial<DownloadSnapshot>) {
    if (this.closed) return;
    Effect.runSync(SubscriptionRef.update(this.state, value => ({...value, ...patch})));
  }
  private indexFiles(packs: Pack[]) {
    this.index = new Map(packs.flatMap(pack => pack.files.map(file => [file.url, file] as const)));
  }
  readyFor(user: number) {
    return this.enabled && !this.checking && this.manifest?.user === user;
  }
  accept(user: number, digest: string, packs: Pack[]) {
    if (this.closed) return;
    if (!this.manifest) {
      this.manifest = {user, digest};
      this.indexFiles(packs);
      this.publish({packs});
      return;
    }
    if (this.manifest.user !== user) throw Error('账号已变化，请重新进入工作空间。');
    this.staged = this.manifest.digest === digest ? undefined : {digest, packs};
    this.applyStaged();
  }
  private applyStaged() {
    if (this.pins || this.reservations.size || !this.staged || !this.manifest) return;
    const {digest, packs} = this.staged;
    this.staged = undefined;
    this.indexFiles(packs);
    this.manifest.digest = digest;
    this.publish({packs});
  }
  readonly hold = subscribe(() => {
    this.pins++;
    return () => {
      this.pins--;
      this.applyStaged();
    };
  });

  readonly close = Effect.gen({self:this}, function*() {
    this.closed = true;
    this.index.clear();
    this.manifest = undefined;
    this.staged = undefined;
    this.channel?.close();
    this.channel = undefined;
    this.reservations.clear();
    yield* FiberHandle.clear(this.work.scans);
    yield* FiberMap.clear(this.work.jobs);
    this.files.close?.();
    this.work.previews.clear();
    this.previewCache.close?.();
    yield* SubscriptionRef.set(this.state, initialSnapshot([], false));
  });

  readonly initialize: (syncTabs?: boolean, account?: number) => Effect.Effect<void> = Effect.fn('Downloads.initialize')({self:this},
    function*(syncTabs = false, account?: number) {
      if (this.closed) return;
      const scope = account ? 'arena-preview-user-' + account : 'arena-preview-files';
      if (account && !this.enabled) {
        this.files = this.storage.files(scope);
        this.previewCache = this.storage.files('arena-card-models-' + account);
      }
      if (syncTabs && !this.channel) this.channel = this.storage.watch(scope, () => {
        if (!this.closed) this.work.inventory(this.check);
      });
      if (!this.enabled) this.publish({enabled: true});
      yield* this.scan;
    },
  );

  private readonly inventory = Effect.gen({self:this}, function*() {
    while (true) {
      const at = this.mutations;
      const hashes = yield* fromPromise(() => this.files.keys());
      // A local commit can overtake a slow cross-tab scan.
      if (at === this.mutations) return new Set(hashes);
    }
  });

  private readonly check = Effect.match(withDeadline(this.inventory, 12000), {
    onSuccess: installed => this.publish({installed, error:'', checking:false}),
    onFailure: () => this.publish({checking:false, error:'无法打开本机资源库，请允许网站存储数据后重试'}),
  });

  readonly scan: Effect.Effect<void> = Effect.suspend(() => {
    if (this.closed) return Effect.void;
    // A tab notification may supersede the first scan. Admission still
    // waits for a real inventory or an explicit storage error.
    const first = this.work.inventory(this.check);
    return Effect.gen({self:this}, function*() {
      yield* Fiber.await(first);
      while (!this.closed && this.checking) {
        const latest = FiberHandle.getUnsafe(this.work.scans);
        if (latest._tag === 'None') break;
        yield* Fiber.await(latest.value);
      }
    });
  });

  asset(url: string) {
    return this.enabled ? this.index.get(localPath(url)) : undefined;
  }
  cacheKey(url: string) {
    return JSON.stringify([url, this.asset(url)?.sha256 ?? this.manifest?.digest]);
  }
  resolve(urls: (string | null | undefined)[]) {
    return unique(urls.flatMap(url => url ? this.asset(url) ?? [] : []));
  }
  missing(items: Asset[]) {
    return unique(items).filter(file => !this.installed.has(file.sha256));
  }

  // The only entry point starting a transfer. Reserve every digest before
  // invoking the transport, including for re-entrant or duplicate clicks.
  enqueue(items: Asset[]) {
    if (this.closed) return;
    const pending = this.missing(items).filter(file => !this.reservations.has(file.sha256));
    if (!pending.length) return;
    void this.checkPersistence();
    const jobs = new Map(this.jobs);
    const batch = pending.map(file => {
      const token = Symbol();
      this.reservations.set(file.sha256, token);
      jobs.set(file.sha256, {state:'queued', done:0});
      return {file, token};
    });
    this.publish({jobs});
    for (const {file, token} of batch) {
      const hash = file.sha256;
      const current = () => this.reservations.get(hash) === token;
      if (!current()) continue;
      const work = this.work.queue.withPermit(Effect.suspend(() =>
        current() ? this.install(file, current) : Effect.void));
      this.work.submit(hash, work.pipe(
        Effect.catch(error => Effect.sync(() => {
          if (current()) this.updateJob(hash, {state:'failed', done:0, error:failure(error)});
        })),
        Effect.ensuring(Effect.sync(() => {
          if (current()) this.reservations.delete(hash);
          this.applyStaged();
        })),
      ));
    }
  }

  cancel(items: Asset[]) {
    const jobs = new Map(this.jobs);
    const active: Fiber.Fiber<void>[] = [];
    for (const {sha256} of unique(items)) {
      this.reservations.delete(sha256);
      jobs.delete(sha256);
      const fiber = FiberMap.getUnsafe(this.work.jobs, sha256);
      if (fiber._tag === 'Some') active.push(fiber.value);
    }
    this.publish({jobs});
    // Invalidate the entire batch first. Releasing a permit cannot accidentally
    // start a canceled item, even when the caller supplies a different order.
    for (const fiber of active.reverse()) fiber.interruptUnsafe();
    this.applyStaged();
  }

  private updateJob(hash: string, job: Job) {
    this.publish({jobs: new Map(this.jobs).set(hash, job)});
  }

  private commit(hash: string, current: () => boolean) {
    this.mutations++;
    const jobs = new Map(this.jobs);
    if (current()) jobs.delete(hash);
    this.publish({installed: new Set(this.installed).add(hash), jobs});
    this.channel?.postMessage('changed');
  }

  private install(file: Asset, current: () => boolean) {
    const hash = file.sha256;
    const {files, download, link} = this;
    const installed = Effect.sync(() => this.commit(hash, current));
    return withFileLock('arena-preview-' + hash, Effect.gen({self:this}, function*() {
      const existing = yield* fromPromise(() => files.get(hash));
      if (existing?.size === file.size) return yield* installed;
      let last = 0, sample = performance.now(), previous = 0, speed = 0;
      const progress = (done: number) => {
        if (!current() || (done && done < file.size && performance.now() - last < 80)) return;
        last = performance.now();
        if (done && last - sample >= 350) {
          speed = Math.max(0, Math.round((done - previous) * 1000 / (last - sample)));
          sample = last;
          previous = done;
        }
        this.updateJob(hash, {state:'downloading', done, speed});
      };
      progress(0);
      const authenticated = hosted && !download;
      const data = yield* (authenticated
        ? link.bytes(file.url, {expected:file.size, hash, progress})
        : fromPromise(signal => (download ?? transfer)(file, signal, progress)));
      if (current()) this.updateJob(hash, {state:'verifying', done:file.size});
      if (data.byteLength !== file.size || (!authenticated && (yield* fromPromise(() => digest(data))) !== hash))
        return yield* Effect.fail(new LocalAssetError({reason:'integrity', message:'文件校验失败，请核对资源版本后重试'}));
      // Cancellation after a verified IndexedDB write starts must not turn
      // a completed transaction into a missing file or release its lock early.
      yield* Effect.uninterruptible(Effect.andThen(
        fromPromise(() => files.put(hash, new Blob([data]))), installed,
      ));
    }));
  }

  readonly discard: (items: Asset[]) => Effect.Effect<void, Error> = Effect.fn('Downloads.remove')({self:this}, function*(items: Asset[]) {
    if (this.closed) return yield* Effect.interrupt;
    const hashes = unique(items).map(item => item.sha256);
    yield* Effect.uninterruptible(Effect.map(fromPromise(() => this.files.remove(hashes)), () => {
      this.mutations++;
      const installed = new Set(this.installed);
      hashes.forEach(hash => installed.delete(hash));
      this.publish({installed});
      this.channel?.postMessage('changed');
    }));
  });

  readPreview(file: FileInfo) {
    return Effect.suspend(() => {
      if (this.closed) return Effect.interrupt;
      return this.work.previews.read(file.sha256,
        this.work.cards.withPermit(readPreview(file, this.previewCache, this.link)));
    });
  }

  readonly readFile: (file: Asset) => Effect.Effect<ArrayBuffer, Error> = Effect.fn('Downloads.read')({self:this}, function*(file: Asset) {
    if (this.closed) return yield* Effect.interrupt;
    const data = yield* fromPromise(() => this.files.get(file.sha256));
    if (data?.size === file.size) return yield* fromPromise(() => data.arrayBuffer());
    this.mutations++;
    const installed = new Set(this.installed);
    installed.delete(file.sha256);
    this.publish({installed});
    return yield* Effect.fail(new LocalAssetError({reason:'missing', message:'本机缺少该资源，请在设置的资源中心补齐'}));
  });
}

export type DownloadPort = Pick<DownloadLibrary,
  'dismissPersistence' | 'snapshot' | 'changes' | 'hold' | 'readyFor' | 'accept' | 'cacheKey' | 'resolve' |
  'initialize' | 'scan' | 'enqueue' | 'cancel' | 'discard' | 'readFile' | 'missing' |
  'asset' | 'readPreview' | 'persistence' | 'persisted' | 'persist' | keyof DownloadSnapshot>;
export class DownloadService extends Context.Service<DownloadService, DownloadPort>()('arena/Downloads') {}
// A single immutable manifest is used from preparation through the final frame.
export const catalogVersion = task(Effect.flatMap(DownloadService, library => library.hold));

export const downloadLayer = (catalog: Pack[] = __ARENA_FILE_CATALOG__, storage: DownloadStorage = browserStorage, transfer?: Transfer) =>
  Layer.effect(DownloadService, Effect.gen(function*() {
    const state = yield* SubscriptionRef.make(initialSnapshot(catalog, true));
    const library = new DownloadLibrary(state, yield* workers, yield* ResourceLink, storage, transfer);
    yield* Effect.addFinalizer(() => library.close);
    return library;
  }));

// Never bypass consent by falling back to the network for a managed binary.
export function readBinary<T>(
  url: string, read: (data: ArrayBuffer) => Promise<T> | T, direct: (signal: AbortSignal) => Promise<T>,
) {
  return Effect.gen(function*() {
    const library = yield* DownloadService;
    const item = library.asset(url);
    if (!item && !hosted) return yield* fromPromise(direct);
    const data = item ? yield* library.readFile(item) : yield* (yield* ResourceLink).bytes(localPath(url));
    return yield* fromPromise(() => Promise.resolve(read(data)));
  });
}
