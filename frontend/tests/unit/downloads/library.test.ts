import {afterEach, beforeEach, expect, onTestFinished, test, vi} from 'vitest';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {ResourceLink, connectionFor} from '@/downloads/connection';
import {ResourcePeer} from '@/downloads/peer';
import {lifetime} from '@/core/lifetime';
import {run} from '@/core/tasks';
import {bytes, DownloadService, downloadLayer, readBinary, type Asset, type DownloadStorage, type Pack} from '@/downloads/library';
import type {FileStore} from '@/downloads/storage';

const model = {url:'/assets/robots/base.glb', size:3,
  sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'};
const alias = {...model, url:'/assets/robots/alternate.glb'};
const other = {url:'/assets/robots/other.glb', size:0,
  sha256:'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'};
const catalog = [{id:'demo', name:'Demo', version:'1', category:'机器人', files:[model,alias,other]}];
const data = () => new Uint8Array([97,98,99]).buffer;

function memory(): FileStore {
  const blobs = new Map<string, Blob>();
  return {
    keys: async ()=>[...blobs.keys()], get: async id=>blobs.get(id),
    put: async (key, blob)=>{blobs.set(key, blob);},
    remove: async keys=>{keys.forEach(key=>blobs.delete(key));},
  };
}

async function openLibrary(packs?: Pack[], store = memory(), transfer?: Parameters<typeof downloadLayer>[2],
  persistence?: DownloadStorage['persistence']) {
  const runtime = ManagedRuntime.make(Layer.provide(downloadLayer(packs, {
    files:name => name.startsWith('arena-card-models') ? memory() : store, watch:() => undefined, persistence,
  }, transfer), Layer.succeed(ResourceLink, connectionFor(new ResourcePeer()))));
  onTestFinished(() => runtime.dispose());
  return runtime.runPromise(DownloadService);
}

beforeEach(()=>{
  vi.stubGlobal('window', {location:new URL('https://arena.example/projects')});
});
afterEach(()=>vi.unstubAllGlobals());

test('the web catalog includes only browser assets, with aliases collapsed by content', async()=>{
  const library = await openLibrary();
  const files=library.packs.flatMap(pack=>pack.files);
  expect(files.length).toBeGreaterThan(0);
  expect(files.every(f=>/^\/(assets|experiments)\//.test(f.url))).toBe(true);
  expect(files.some(f=>f.url.endsWith('.obj'))).toBe(false);
  expect(bytes([model,alias])).toBe(3);
});

test('looking up assets, reopening the app or removing a file never initiates a transfer', async()=>{
  const store=memory(), transfer=vi.fn(async()=>data());
  const lib=await openLibrary(catalog,store,transfer);
  await run(lib.initialize());
  const selection=lib.resolve([model.url+'?appearance=2',null,alias.url]);
  expect(selection).toHaveLength(1);
  expect(lib.resolve(['https://elsewhere.example'+model.url])).toHaveLength(0);
  await expect(run(lib.readFile(model))).rejects.toThrow('本机缺少');
  expect(transfer).not.toHaveBeenCalled();
  lib.enqueue(selection);
  lib.enqueue([model,alias]);
  await vi.waitFor(()=>expect(lib.installed.has(model.sha256)).toBe(true));
  const reopened=await openLibrary(catalog,store,transfer);
  await run(reopened.initialize());
  expect(reopened.missing([model,alias,other])).toEqual([other]);
  expect(await run(reopened.readFile(alias))).toEqual(data());
  reopened.enqueue([model]);
  await run(reopened.discard([alias]));
  expect(await store.keys()).toEqual([]);
  expect(transfer).toHaveBeenCalledTimes(1);
});

test('verified updates wait for all editors and never reuse a previous model at the same URL', async () => {
  const transfer = vi.fn(async () => data());
  const lib = await openLibrary([], memory(), transfer);
  lib.accept(8, 'one', catalog);
  await run(lib.initialize());
  expect(lib.readyFor(8)).toBe(true);
  expect(lib.readyFor(9)).toBe(false);
  const before = lib.cacheKey(model.url);
  const leave = lifetime(lib.hold), second = lifetime(lib.hold);
  const next = [{...catalog[0], files:[{...other, url:model.url}]}];
  lib.accept(8, 'two', next);
  leave();
  leave();
  expect(lib.cacheKey(model.url)).toBe(before);
  expect(lib.asset(model.url)).toBe(model);
  expect(() => lib.accept(9, 'other user', catalog)).toThrow('账号已变化');
  second();
  await vi.waitFor(() => expect(lib.cacheKey(model.url)).not.toBe(before));
  expect(lib.asset(model.url)?.sha256).toBe(other.sha256);
  expect(lib.packs).toBe(next);
  expect(transfer).not.toHaveBeenCalled();
});

test('a later manifest can cancel a staged update without replacing an active index', async () => {
  const lib = await openLibrary([], memory());
  lib.accept(8, 'one', catalog);
  await run(lib.initialize());
  const release = lifetime(lib.hold);
  lib.accept(8, 'two', []);
  lib.accept(8, 'one', catalog);
  release();
  expect(lib.asset(model.url)).toBe(model);
});

test('a bad file does not poison the local copy or block other downloads, retry skips completed files',async()=>{
  const store=memory();
  const transfer=vi.fn(async(file:Asset)=>file===model?data():new ArrayBuffer(0));
  transfer.mockResolvedValueOnce(new Uint8Array([1,2,3]).buffer);
  const lib=await openLibrary(catalog,store,transfer);
  await run(lib.initialize());
  lib.enqueue([model,other]);
  await vi.waitFor(()=>expect(lib.installed.has(other.sha256)).toBe(true));
  expect(lib.jobs.get(model.sha256)?.error).toMatch(/校验失败/);
  expect(await store.keys()).toEqual([other.sha256]);
  lib.enqueue([model,other]);
  await vi.waitFor(()=>expect(lib.installed.size).toBe(2));
  expect(transfer).toHaveBeenCalledTimes(3);
});

test('canceling a batch stops queued items and aborts the in-flight transfer before saving',async()=>{
  const store=memory();
  const transfer=vi.fn((_file:Asset,signal:AbortSignal)=>new Promise<ArrayBuffer>((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  }));
  const lib=await openLibrary(catalog,store,transfer);
  await run(lib.initialize());
  lib.enqueue([model,other]);
  await vi.waitFor(()=>expect(transfer).toHaveBeenCalledTimes(1));
  lib.cancel([model,other]);
  expect(transfer.mock.calls[0][1].aborted).toBe(true);
  expect(await store.keys()).toEqual([]);
  expect(lib.jobs.size).toBe(0);
  expect(transfer).toHaveBeenCalledTimes(1);
});

test('canceling after a verified transaction began still publishes a completed commit', async () => {
  const store = memory();
  const put = store.put;
  let finish!: () => void;
  const commit = new Promise<void>(done => {finish = done;});
  const writing = vi.fn(async (hash: string, blob: Blob) => { await commit; await put(hash, blob); });
  store.put = writing;
  const lib = await openLibrary(catalog, store, async () => data());
  await run(lib.initialize());
  lib.enqueue([model]);
  await vi.waitFor(() => expect(writing).toHaveBeenCalledOnce());
  lib.cancel([model]);
  finish();
  await vi.waitFor(() => expect(lib.installed.has(model.sha256)).toBe(true));
  expect(lib.jobs.size).toBe(0);
  expect(await store.keys()).toEqual([model.sha256]);
});

test('a slow inventory cannot overwrite a more recent commit', async () => {
  const store = memory();
  const lib = await openLibrary(catalog, store, async () => data());
  await run(lib.initialize());
  let release!: () => void;
  const slow = new Promise<string[]>(done => {release = () => done([]);});
  const keys = store.keys;
  store.keys = vi.fn(keys).mockReturnValueOnce(slow);
  const scan = run(lib.scan);
  lib.enqueue([model]);
  await vi.waitFor(() => expect(lib.installed.has(model.sha256)).toBe(true));
  release();
  await scan;
  expect(lib.installed.has(model.sha256)).toBe(true);
  expect(store.keys).toHaveBeenCalledTimes(2);
});

test('a rolled-back write is not marked installed',async()=>{
  const store=memory();
  store.put=async()=>{throw new DOMException('quota','QuotaExceededError');};
  const lib=await openLibrary(catalog,store,async()=>data());
  await run(lib.initialize());
  lib.enqueue([model]);
  await vi.waitFor(()=>expect(lib.jobs.get(model.sha256)?.error).toContain('空间不足'));
  expect(lib.installed.size).toBe(0);
});

test('a missing optional model can be read by digest through the same origin preview endpoint',async()=>{
  const store=memory();
  const request=vi.fn(async()=>new Response(data()));
  request.mockResolvedValueOnce(new Response(null,{status:404}));
  vi.stubGlobal('fetch',request);
  const lib=await openLibrary(catalog,store);
  await run(lib.initialize());
  lib.enqueue([model]);
  await vi.waitFor(()=>expect(lib.installed.size).toBe(1));
  expect(request.mock.calls.map(call=>call.at(0))).toEqual([model.url,'/api/v1/resources/objects/'+model.sha256]);
});

test('a scoped library isolates stores and cancels its queue and tab channel on release', async () => {
  const close = vi.fn();
  const files = vi.fn(() => memory());
  const watch = vi.fn(() => ({close, postMessage:vi.fn()}));
  const pending = vi.fn((_file: Asset, _signal: AbortSignal) => new Promise<ArrayBuffer>(() => {}));
  const runtime = ManagedRuntime.make(Layer.provideMerge(
    downloadLayer(catalog, {files, watch}, pending),
    Layer.succeed(ResourceLink, connectionFor(new ResourcePeer())),
  ));
  try {
    const library = await runtime.runPromise(DownloadService);
    const initial = library.snapshot();
    await runtime.runPromise(library.initialize(true, 77));
    expect(files).toHaveBeenCalledWith('arena-preview-user-77');
    expect(files).toHaveBeenCalledWith('arena-card-models-77');
    expect(watch).toHaveBeenCalledWith('arena-preview-user-77', expect.any(Function));
    const direct = vi.fn(async () => data());
    await expect(runtime.runPromise(readBinary(model.url, value => value, direct)))
      .rejects.toMatchObject({_tag:'LocalAssetError', reason:'missing'});
    expect(direct).not.toHaveBeenCalled();
    expect(pending).not.toHaveBeenCalled();
    library.enqueue([model, other]);
    await vi.waitFor(() => expect(pending).toHaveBeenCalledOnce());
    expect(library.snapshot().jobs.size).toBe(2);
    expect(initial.jobs.size).toBe(0);
    expect(initial.enabled).toBe(false);
  } finally {
    await runtime.dispose();
  }
  expect(close).toHaveBeenCalledOnce();
  expect(pending).toHaveBeenCalledOnce();
  expect(pending.mock.calls[0][1].aborted).toBe(true);
});

test('late progress cannot replace a retry and batch cancellation is independent of input order', async () => {
  const pending = vi.fn((_file: Asset, _signal: AbortSignal, _progress: (n: number) => void) =>
    new Promise<ArrayBuffer>(() => {}));
  const library = await openLibrary(catalog, memory(), pending);
  await run(library.initialize());
  library.enqueue([model, other]);
  await vi.waitFor(() => expect(pending).toHaveBeenCalledOnce());
  library.cancel([other, model]);
  library.enqueue([model]);
  await vi.waitFor(() => expect(pending).toHaveBeenCalledTimes(2));
  expect(pending.mock.calls[1][0]).toBe(model);
  pending.mock.calls[0][2](3);
  expect(library.jobs.get(model.sha256)?.done).toBe(0);
  library.cancel([model]);
});

test('a disposed library erases its snapshot and stale actions cannot reopen its files', async () => {
  const files = memory();
  const get = vi.spyOn(files, 'get'), remove = vi.spyOn(files, 'remove');
  const runtime = ManagedRuntime.make(Layer.provide(downloadLayer([], {
    files:() => files, watch:() => undefined,
  }), Layer.succeed(ResourceLink, connectionFor(new ResourcePeer()))));
  const library = await runtime.runPromise(DownloadService);
  library.accept(7, 'version', catalog);
  await runtime.runPromise(library.initialize(false, 7));
  expect(library.readyFor(7)).toBe(true);
  const read = library.readFile(model);
  const discard = library.discard([model]);
  await runtime.dispose();
  library.accept(7, 'late', catalog);
  library.enqueue([model]);
  expect(library.readyFor(7)).toBe(false);
  expect(library.packs).toEqual([]);
  expect(library.asset(model.url)).toBeUndefined();
  expect(library.jobs.size).toBe(0);
  await expect(run(read)).rejects.toBeDefined();
  await expect(run(discard)).rejects.toBeDefined();
  expect(get).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

test('persistence is offered only on download and skipping lasts for the tab visit', async () => {
  const seen = new Map<string,string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key:string) => seen.get(key) ?? null,
    setItem: (key:string, value:string) => seen.set(key, value),
  });
  const persisted = vi.fn(async () => false);
  async function visit() {
    const runtime = ManagedRuntime.make(Layer.provide(downloadLayer(catalog, {
      files:() => memory(), watch:() => undefined,
      persistence:() => ({persisted, persist:async () => false}),
    }, async () => data()), Layer.succeed(ResourceLink, connectionFor(new ResourcePeer()))));
    onTestFinished(() => runtime.dispose());
    return runtime.runPromise(DownloadService);
  }
  const first = await visit();
  expect(persisted).not.toHaveBeenCalled();
  first.enqueue([model]);
  await vi.waitFor(() => expect(first.offerPersistence).toBe(true));
  first.dismissPersistence();
  const refresh = await visit();
  refresh.enqueue([model]);
  expect(refresh.offerPersistence).toBe(false);
  expect(persisted).toHaveBeenCalledTimes(1);
  seen.clear();
  const next = await visit();
  next.enqueue([model]);
  await vi.waitFor(() => expect(next.offerPersistence).toBe(true));
  persisted.mockResolvedValue(true);
  const granted = await visit();
  granted.enqueue([model]);
  await vi.waitFor(() => expect(granted.persistent).toBe(true));
  expect(granted.offerPersistence).toBe(false);
});

test('an explicit request wins over a pending first-download check and a stale status read', async () => {
  const seen = new Map<string,string>();
  vi.stubGlobal('sessionStorage', {
    getItem:(key:string) => seen.get(key) ?? null,
    setItem:(key:string, value:string) => seen.set(key, value),
  });
  let finish!: (granted:boolean) => void;
  const check = new Promise<boolean>(resolve => {finish = resolve;});
  const persisted = vi.fn(() => check);
  const persist = vi.fn(async () => true);
  const library = await openLibrary(catalog, memory(), async () => data(), () => ({persisted, persist}));
  library.enqueue([model]);
  await vi.waitFor(() => expect(persisted).toHaveBeenCalledOnce());
  const status = run(library.persisted);
  await vi.waitFor(() => expect(persisted).toHaveBeenCalledTimes(2));
  expect(await run(library.persist)).toBe(true);
  finish(false);
  expect(await status).toBe(true);
  expect(library.persistent).toBe(true);
  expect(library.offerPersistence).toBe(false);
  expect(seen.get('arena.storage-prompt.seen')).toBe('1');
});
