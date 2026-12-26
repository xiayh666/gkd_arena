import * as Semaphore from 'effect/Semaphore';
import * as Effect from 'effect/Effect';
import {fromPromise, run, withDeadline} from '../core/tasks';
import {subscribe} from '../core/lifetime';
import {TaskSlot} from '../core/TaskSlot';
import {withFileLock} from '../core/files';
import {hosted,peer} from './peer';
import { BrowserFiles, type FileStore } from './storage';

export type FileInfo = {url: string; size: number; sha256: string};
export type Asset = FileInfo & {preview?: FileInfo};
export type Pack = {id: string; name: string; category: string; version: string; files: Asset[]};
export type Job = {state: 'queued' | 'downloading' | 'verifying' | 'failed'; done: number; speed?:number; error?: string};
declare const __ARENA_FILE_CATALOG__: Pack[];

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
  if(hosted)return peer.buffer(item.url,{signal,expected:item.size,hash:item.sha256,progress});
  const options = {signal, cache: 'no-store' as const, credentials: 'same-origin' as const};
  if (!globalThis.crypto?.subtle) throw Error('请通过 HTTPS 或本机地址打开 Arena 以校验资源');
  let response = await fetch(item.url, options);
  if (response.status === 404 || response.headers.get('content-type')?.startsWith('text/html')) {
    await response.body?.cancel();
    // A thin Compose installation can stream an optional preview from the store.
    response = await fetch('/api/v1/resources/objects/' + item.sha256, options);
  }
  if (response.status !== 200 || !response.body || response.headers.get('content-type')?.startsWith('text/html'))
    throw Error('资源暂不可用，请检查资源服务后重试');
  const data = new Uint8Array(item.size);
  const reader = response.body.getReader();
  let offset = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    if (offset + value.length > data.length) {
      await reader.cancel();
      throw Error('文件大小与发布清单不一致');
    }
    data.set(value, offset);
    offset += value.length;
    progress(offset);
  }
  if (offset !== item.size) throw Error('下载中断，文件不完整');
  return data.buffer;
}

async function digest(data: ArrayBuffer) {
  if (!globalThis.crypto?.subtle) throw Error('请通过 HTTPS 或本机地址打开 Arena 以校验资源');
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join('');
}

// One queue for the whole tab. Navigation only removes views, never starts transfers.
export class DownloadLibrary {
  private index = new Map<string, Asset>();
  private listeners = new Set<() => void>();
  private readonly queue = Semaphore.makeUnsafe(1);
  private readonly transfers = new Map<string, AbortController>();
  private channel?: BroadcastChannel;
  private revision = 0;
  private readonly inventory = new TaskSlot();
  private mutations = 0;
  previewCache: FileStore = new BrowserFiles('arena-card-models');
  enabled = false;
  checking = true;
  error = '';
  installed = new Set<string>();
  jobs = new Map<string, Job>();

  private manifest?: {user: number; digest: string};
  private staged?: {digest: string; packs: Pack[]};
  private pins = 0;

  constructor(private catalog: Pack[], private files: FileStore, private download: Transfer = transfer) {
    this.replace(catalog);
  }
  get packs() { return this.catalog; }

  private replace(packs: Pack[]) {
    this.catalog = packs;
    this.index = new Map(packs.flatMap(pack => pack.files.map(file => [file.url, file] as const)));
  }
  readyFor(user: number) {
    return this.enabled && !this.checking && this.manifest?.user === user;
  }
  // One account per document. A verified update can be staged while an
  // editor owns the previous manifest. No file transfer is started here.
  accept(user: number, digest: string, packs: Pack[]) {
    if (!this.manifest) {
      this.manifest = {user, digest};
      this.replace(packs);
      return;
    }
    if (this.manifest.user !== user) throw Error('账号已变化，请重新进入工作空间。');
    this.staged = this.manifest.digest === digest ? undefined : {digest, packs};
    this.applyStaged();
  }
  private applyStaged() {
    if (this.pins || !this.staged || !this.manifest) return;
    const {digest, packs} = this.staged;
    this.staged = undefined;
    this.replace(packs);
    this.manifest.digest = digest;
    this.notify();
  }
  // One lease spans the preparation, first frame and mounted editor.
  // Activation can start from a card before the address bar changes.
  readonly hold = subscribe(() => {
    this.pins++;
    return () => {
      this.pins--;
      this.applyStaged();
    };
  });

  snapshot = () => this.revision;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private notify() {
    this.revision++;
    this.listeners.forEach(fn => fn());
  }

  async start(syncTabs = false, account?: number) {
    // A hosted tab binds to one identity for its lifetime. The owner can
    // continue using downloads made before the site added user accounts.
    const scope = account ? 'arena-preview-user-' + account : 'arena-preview-files';
    if (account && !this.enabled) {
      this.files = new BrowserFiles(scope);
      this.previewCache = new BrowserFiles('arena-card-models-' + account);
    }
    this.enabled = true;
    if (syncTabs && typeof BroadcastChannel !== 'undefined' && !this.channel) {
      try {
        this.channel = new BroadcastChannel(scope);
        this.channel.onmessage = () => void this.refresh();
      } catch {
        // Some private browser contexts permit IndexedDB but disallow channels.
      }
    }
    await this.refresh();
  }

  async refresh() {
    const snapshot = Effect.gen({self:this}, function*() {
      // A scan started before a local commit can contain obsolete keys.
      // Read again in that case, without discarding other tabs' updates.
      while (true) {
        const at = this.mutations;
        const hashes = yield* fromPromise(() => this.files.keys());
        if (at === this.mutations) return hashes;
      }
    });
    await this.inventory.start(withDeadline(snapshot, 12000), {
      success: hashes => {
        this.installed = new Set(hashes);
        this.error = '';
      },
      failure: () => { this.error = '无法打开本机资源库，请允许网站存储数据后重试'; },
      settled: () => { this.checking = false; this.notify(); },
    }, 'latest');
  }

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

  // The only entry point for starting a transfer. Called by an explicit UI action.
  enqueue(items: Asset[]) {
    for (const file of this.missing(items)) {
      const hash = file.sha256;
      if (this.transfers.has(hash)) continue;
      const controller = new AbortController();
      this.transfers.set(hash, controller);
      this.jobs.set(hash, {state: 'queued', done: 0});
      const work = this.queue.withPermits(1)(this.install(file, controller.signal));
      void run(work, controller.signal).catch(error => {
        if (!controller.signal.aborted)
          this.jobs.set(hash, {state:'failed', done:0, error: failure(error)});
      }).finally(() => {
        if (this.transfers.get(hash) === controller) this.transfers.delete(hash);
        this.notify();
      });
    }
    this.notify();
  }

  cancel(items: Asset[]) {
    // Remove waiters first so interrupting the holder cannot start the next
    // canceled download while the batch is still being processed.
    const controllers: AbortController[] = [];
    for (const {sha256} of items) {
      const active = this.transfers.get(sha256);
      if (active) controllers.push(active);
      this.transfers.delete(sha256);
      this.jobs.delete(sha256);
    }
    controllers.reverse().forEach(controller => controller.abort());
    this.notify();
  }

  private install(file: Asset, signal: AbortSignal) {
    const hash = file.sha256;
    const {files, download, jobs} = this;
    const notify = () => this.notify();
    const installed = Effect.sync(() => {
      this.mutations++;
      this.installed.add(hash);
      if (this.transfers.get(hash)?.signal === signal) jobs.delete(hash);
      this.channel?.postMessage('changed');
      notify();
    });
    return withFileLock('arena-preview-' + hash, Effect.gen(function*() {
      const existing = yield* fromPromise(() => files.get(hash));
      if (existing?.size === file.size) return yield* installed;
      let last = 0, sample = performance.now(), previous = 0, speed = 0;
      const progress = (done: number) => {
        if (signal.aborted || (done && done < file.size && performance.now() - last < 80)) return;
        last = performance.now();
        if (done && last - sample >= 350) {
          speed = Math.round((done - previous) * 1000 / (last - sample));
          sample = last;
          previous = done;
        }
        jobs.set(hash, {state: 'downloading', done, speed});
        notify();
      };
      progress(0);
      const data = yield* fromPromise(abort => download(file, abort, progress));
      jobs.set(hash, {state: 'verifying', done: file.size});
      notify();
      if (data.byteLength !== file.size || (!hosted && (yield* fromPromise(() => digest(data))) !== hash))
        return yield* Effect.fail(Error('文件校验失败，请核对资源版本后重试'));
      // Once a transaction starts, wait for commit or rollback before unlocking.
      yield* Effect.uninterruptible(Effect.andThen(
        fromPromise(() => files.put(hash, new Blob([data]))), installed,
      ));
    }));
  }

  remove(items: Asset[]) {
    const hashes = unique(items).map(item => item.sha256);
    return run(Effect.map(fromPromise(() => this.files.remove(hashes)), () => {
      this.mutations++;
      hashes.forEach(hash => this.installed.delete(hash));
      this.channel?.postMessage('changed');
      this.notify();
    }));
  }

  read(file: Asset) {
    return run(Effect.flatMap(fromPromise(() => this.files.get(file.sha256)), data => {
      if (data?.size === file.size) return fromPromise(() => data.arrayBuffer());
      this.mutations++;
      this.installed.delete(file.sha256);
      this.notify();
      return Effect.fail(Error('本机缺少该资源，请从下载中心补齐'));
    }));
  }
}

export const downloads = new DownloadLibrary(__ARENA_FILE_CATALOG__, new BrowserFiles());

// Never bypass consent by falling back to the network for a managed binary.
export function binaryTask<T>(
  url: string, read: (data: ArrayBuffer) => Promise<T> | T, direct: (signal: AbortSignal) => Promise<T>,
) {
  return Effect.suspend(() => {
    const item = downloads.asset(url);
    if (!item && !hosted) return fromPromise(direct);
    const data = item
      ? fromPromise(() => downloads.read(item))
      : fromPromise(signal => peer.buffer(localPath(url), {signal}));
    return Effect.flatMap(data, bytes => fromPromise(() => Promise.resolve(read(bytes))));
  });
}
