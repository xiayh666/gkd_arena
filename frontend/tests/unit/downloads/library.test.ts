import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {lifetime} from '@/core/lifetime';
import {bytes, DownloadLibrary, downloads, type Asset} from '@/downloads/library';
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

beforeEach(()=>{
  vi.stubGlobal('window', {location:new URL('https://arena.example/projects')});
});
afterEach(()=>vi.unstubAllGlobals());

test('the web catalog includes only browser assets, with aliases collapsed by content', ()=>{
  const files=downloads.packs.flatMap(pack=>pack.files);
  expect(files.length).toBeGreaterThan(0);
  expect(files.every(f=>/^\/(assets|experiments)\//.test(f.url))).toBe(true);
  expect(files.some(f=>f.url.endsWith('.obj'))).toBe(false);
  expect(bytes([model,alias])).toBe(3);
});

test('looking up assets, reopening the app or removing a file never initiates a transfer', async()=>{
  const store=memory(), transfer=vi.fn(async()=>data());
  const lib=new DownloadLibrary(catalog,store,transfer);
  await lib.start();
  const selection=lib.resolve([model.url+'?appearance=2',null,alias.url]);
  expect(selection).toHaveLength(1);
  expect(lib.resolve(['https://elsewhere.example'+model.url])).toHaveLength(0);
  await expect(lib.read(model)).rejects.toThrow('本机缺少');
  expect(transfer).not.toHaveBeenCalled();
  lib.enqueue(selection);
  lib.enqueue([model,alias]);
  await vi.waitFor(()=>expect(lib.installed.has(model.sha256)).toBe(true));
  const reopened=new DownloadLibrary(catalog,store,transfer);
  await reopened.start();
  expect(reopened.missing([model,alias,other])).toEqual([other]);
  expect(await reopened.read(alias)).toEqual(data());
  reopened.enqueue([model]);
  await reopened.remove([alias]);
  expect(await store.keys()).toEqual([]);
  expect(transfer).toHaveBeenCalledTimes(1);
});

test('verified updates wait for all editors and never reuse a previous model at the same URL', async () => {
  const transfer = vi.fn(async () => data());
  const lib = new DownloadLibrary([], memory(), transfer);
  lib.accept(8, 'one', catalog);
  await lib.start();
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
  const lib = new DownloadLibrary([], memory());
  lib.accept(8, 'one', catalog);
  await lib.start();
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
  const lib=new DownloadLibrary(catalog,store,transfer);
  await lib.start();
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
  const lib=new DownloadLibrary(catalog,store,transfer);
  await lib.start();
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
  const lib = new DownloadLibrary(catalog, store, async () => data());
  await lib.start();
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
  const lib = new DownloadLibrary(catalog, store, async () => data());
  await lib.start();
  let release!: () => void;
  const slow = new Promise<string[]>(done => {release = () => done([]);});
  const keys = store.keys;
  store.keys = vi.fn(keys).mockReturnValueOnce(slow);
  const scan = lib.refresh();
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
  const lib=new DownloadLibrary(catalog,store,async()=>data());
  await lib.start();
  lib.enqueue([model]);
  await vi.waitFor(()=>expect(lib.jobs.get(model.sha256)?.error).toContain('空间不足'));
  expect(lib.installed.size).toBe(0);
});

test('a missing optional model can be read by digest through the same origin preview endpoint',async()=>{
  const store=memory();
  const request=vi.fn(async()=>new Response(data()));
  request.mockResolvedValueOnce(new Response(null,{status:404}));
  vi.stubGlobal('fetch',request);
  const lib=new DownloadLibrary(catalog,store);
  await lib.start();
  lib.enqueue([model]);
  await vi.waitFor(()=>expect(lib.installed.size).toBe(1));
  expect(request.mock.calls.map(call=>call.at(0))).toEqual([model.url,'/api/v1/resources/objects/'+model.sha256]);
});
