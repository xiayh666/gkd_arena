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
  private queue = new Map<string, Asset>();
  private current?: {hash: string; controller: AbortController};
  private channel?: BroadcastChannel;
  private revision = 0;
  private refreshId = 0;
  previewCache: FileStore = new BrowserFiles('arena-card-models');
  enabled = false;
  checking = true;
  error = '';
  installed = new Set<string>();
  jobs = new Map<string, Job>();

  constructor(readonly packs: Pack[], private files: FileStore, private download: Transfer = transfer) {
    this.configure(packs);
  }

  // Resolve the complete trusted manifest before the first download gate.
  configure(packs:Pack[]) {
    if(this.enabled)throw Error('资源清单已加载');
    if(packs!==this.packs)this.packs.splice(0,this.packs.length,...packs);
    this.index.clear();
    for(const pack of packs){
      for(const file of pack.files)this.index.set(file.url,file);
    }
  }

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
    const id = ++this.refreshId;
    try {
      const hashes = await this.files.keys();
      if (id !== this.refreshId) return;
      this.installed = new Set(hashes);
      this.error = '';
    } catch {
      if (id === this.refreshId) this.error = '无法打开本机资源库，请允许网站存储数据后重试';
    } finally {
      if (id === this.refreshId) { this.checking = false; this.notify(); }
    }
  }

  asset(url: string) {
    return this.enabled ? this.index.get(localPath(url)) : undefined;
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
      if ((this.current?.hash === hash && !this.current.controller.signal.aborted) || this.queue.has(hash)) continue;
      this.queue.set(hash, file);
      this.jobs.set(hash, {state: 'queued', done: 0});
    }
    this.notify();
    void this.next();
  }

  cancel(items: Asset[]) {
    for (const {sha256} of items) {
      this.queue.delete(sha256);
      if (this.current?.hash === sha256) this.current.controller.abort();
      this.jobs.delete(sha256);
    }
    this.notify();
  }

  private async next() {
    if (this.current || !this.queue.size) return;
    const file = this.queue.values().next().value!;
    const hash = file.sha256;
    this.queue.delete(hash);
    const controller = new AbortController();
    this.current = {hash, controller};
    const signal = controller.signal;
    const run = async () => {
      signal.throwIfAborted();
      const existing = await this.files.get(hash);
      if (existing?.size === file.size) return;
      signal.throwIfAborted();
      let last = 0, sample = performance.now(), previous=0,speed=0;
      const progress = (done: number) => {
        signal.throwIfAborted();
        if (done && done < file.size && performance.now() - last < 80) return;
        last = performance.now();
        if(done && last-sample>=350){
          speed=Math.round((done-previous)*1000/(last-sample));
          sample=last;
          previous=done;
        }
        this.jobs.set(hash, {state: 'downloading', done, speed});
        this.notify();
      };
      progress(0);
      const data = await this.download(file, signal, progress);
      signal.throwIfAborted();
      this.jobs.set(hash, {state: 'verifying', done: file.size});
      this.notify();
      if (data.byteLength !== file.size || (!hosted && await digest(data) !== hash))
        throw Error('文件校验失败，请核对资源版本后重试');
      signal.throwIfAborted();
      await this.files.put(hash, new Blob([data]));
    };
    try {
      if (navigator.locks) await navigator.locks.request('arena-preview-' + hash, {signal}, run);
      else await run();
      this.installed.add(hash);
      this.jobs.delete(hash);
      this.channel?.postMessage('changed');
    } catch (error) {
      if (!signal.aborted) this.jobs.set(hash, {state: 'failed', done: 0, error: failure(error)});
    } finally {
      this.current = undefined;
      this.notify();
      void this.next();
    }
  }

  async remove(items: Asset[]) {
    const hashes = unique(items).map(item => item.sha256);
    await this.files.remove(hashes);
    hashes.forEach(hash => this.installed.delete(hash));
    this.channel?.postMessage('changed');
    this.notify();
  }

  async read(file: Asset) {
    const data = await this.files.get(file.sha256);
    if (data?.size === file.size) return data.arrayBuffer();
    this.installed.delete(file.sha256);
    this.notify();
    throw Error('本机缺少该资源，请从下载中心补齐');
  }
}

export const downloads = new DownloadLibrary(__ARENA_FILE_CATALOG__, new BrowserFiles());

// Never bypass consent by falling back to the network for a managed binary.
export async function loadBinary<T>(
  url: string, read: (data: ArrayBuffer) => Promise<T> | T, direct: () => Promise<T>,
): Promise<T> {
  const item = downloads.asset(url);
  if (item) return read(await downloads.read(item));
  return hosted ? read(await peer.buffer(localPath(url))) : direct();
}
