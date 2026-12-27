import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { offlineMessage, ResourcePeer } from '@/downloads/peer';
import { routeLabels } from '@/downloads/connection';
import { SiteConnection } from '@/downloads/siteChannel';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

const bytes = (s: string) => new TextEncoder().encode(s);
const hash = (s: string) => bytesToHex(sha256(bytes(s)));
const header = JSON.stringify({ status: 200, size: 3 });
const finish = JSON.stringify({ done: 3, sha256: hash('abc') });
function provider(frames: (string | ArrayBuffer)[]) {
  const dc = {
    readyState: 'open',
    close: vi.fn(),
    send: vi.fn(() =>
      queueMicrotask(() => {
        for (const data of frames) dc.onmessage?.({ data });
      }),
    ),
    onmessage: null as ((event: { data: unknown }) => void) | null,
  };
  const client = new ResourcePeer();
  const pc = { createDataChannel: () => dc } as unknown as RTCPeerConnection;
  vi.spyOn(client, 'connect').mockResolvedValue(pc);
  return { client, dc };
}
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('an unavailable peer must not fetch any URL', async () => {
  vi.stubGlobal('RTCPeerConnection', undefined);
  const client = new ResourcePeer();
  client.configure(1, { stun: '', previews: '' });
  await expect(client.buffer('/assets/robots/demo.glb')).rejects.toThrow(offlineMessage);
  expect(client.snapshot()).toBe('failed');
  expect(fetch).not.toHaveBeenCalled();
});

test('direct frames have to match the manifest and the final digest before storage', async () => {
  const { client, dc } = provider([header, bytes('a').buffer, bytes('bc').buffer, finish]);
  const progress = vi.fn();
  const data = await client.buffer('/assets/robots/demo.glb', { expected: 3, hash: hash('abc'), progress });
  expect(bytesToHex(new Uint8Array(data))).toBe('616263');
  expect(progress.mock.calls.map(([n]) => n)).toEqual([1, 3]);
  expect(dc.close).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test.each([
  {
    title: 'wrong manifest hash',
    frames: [header, bytes('abc').buffer, finish],
    digest: hash('xyz'),
    text: '校验失败',
  },
  {
    title: 'corrupt data',
    frames: [header, bytes('abd').buffer, finish],
    digest: hash('abc'),
    text: '校验失败',
  },
  { title: 'incomplete', frames: [header, bytes('ab').buffer, finish], digest: hash('abc'), text: '不完整' },
  {
    title: 'oversized',
    frames: [header, bytes('abcd').buffer, finish],
    digest: hash('abc'),
    text: '超出预期',
  },
  {
    title: 'unexpected length',
    frames: [JSON.stringify({ status: 200, size: 9 })],
    digest: hash('abc'),
    text: '大小',
  },
  { title: 'out-of-order', frames: [bytes('a').buffer, header], digest: hash('abc'), text: '格式无效' },
  { title: 'busy', frames: [JSON.stringify({ status: 429 })], digest: hash('abc'), text: '繁忙' },
])('rejects $title without HTTP fallback', async ({ frames, digest, text }) => {
  const { client, dc } = provider(frames);
  await expect(client.buffer('/assets/robots/demo.glb', { expected: 3, hash: digest })).rejects.toThrow(text);
  expect(dc.close).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test('cancel stops the current file and ignores buffered frames', async () => {
  const controller = new AbortController();
  const { client, dc } = provider([header, bytes('a').buffer, bytes('bc').buffer, finish]);
  const write = vi.fn(() => controller.abort());
  await expect(client.receive('/demo', write, { signal: controller.signal })).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(write).toHaveBeenCalledOnce();
  expect(dc.close).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test('stream decompression verifies the original bytes and reports original progress', async () => {
  const zipped = await compressed('abc');
  const { client } = provider([
    JSON.stringify({ status: 200, gzip: true, size: 3 }),
    zipped.slice(0, 6).buffer,
    zipped.slice(6).buffer,
    finish,
  ]);
  const progress = vi.fn();
  const data = await client.buffer('/demo', { expected: 3, hash: hash('abc'), progress });
  expect(new TextDecoder().decode(data)).toBe('abc');
  expect(progress).toHaveBeenLastCalledWith(3);
});
test('truncated compression never produces a complete file', async () => {
  const broken = (await compressed('abc')).slice(0, -6);
  const { client } = provider([JSON.stringify({ status: 200, gzip: true, size: 3 }), broken.buffer, finish]);
  await expect(client.buffer('/demo', { expected: 3 })).rejects.toThrow();
});
async function compressed(text: string) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function directConnection(iceTransport?: EventTarget) {
  const ready = {readyState:'open', send:vi.fn(), close:vi.fn(), onmessage:null as ((event: {data: string}) => void) | null};
  const open = vi.fn(() => ready);
  const close = vi.fn();
  class TestConnection {
    connectionState = 'connected';
    sctp = iceTransport && {transport:{iceTransport}};
    localDescription = { sdp: 'local' };
    iceGatheringState = 'complete';
    createDataChannel = open;
    createOffer = async () => this.localDescription;
    setLocalDescription = vi.fn(async()=>{});
    setRemoteDescription = vi.fn(async()=>{});
    addEventListener = vi.fn();
    removeEventListener = vi.fn();
    close = close;
  }
  vi.stubGlobal('RTCPeerConnection', TestConnection);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({type:'answer', sdp:'remote'})));
  return {ready, open, close, hint: (data: string) => ready.onmessage?.({data})};
}

test('startup uses the existing ready channel without waiting for an optional network hint', async () => {
  const {ready, open, hint} = directConnection();
  const client = new ResourcePeer();
  client.configure(1, { stun: '', previews: '' });
  const stages: number[] = [];
  const off = client.subscribe(() => stages.push(client.openingStep()));
  const pc = await client.connect();
  expect(stages).toEqual([3, 4, 5]);
  expect(await client.connect()).toBe(pc);
  expect(ready.send).toHaveBeenCalledWith('ok');
  expect(client.route()).toEqual({transport:'webrtc'});
  hint('wg0');
  expect(routeLabels(client.route()!).status).toBe('已直连一体机 · WebRTC');
  const changed = vi.fn();
  const unsubscribe = client.subscribeRoute(changed);
  hint('tailscale');
  expect(client.route()).toEqual({transport:'webrtc', network:'tailscale'});
  expect(routeLabels(client.route()!).status).toBe('已连接一体机 · Tailscale');
  expect(changed).toHaveBeenCalledOnce();
  expect(stages).toEqual([3, 4, 5]);
  unsubscribe();
  expect(open).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledWith('arena-ready');
  client.close();
  expect(ready.onmessage).toBeNull();
  expect(client.route()).toBeUndefined();
  expect(client.openingStep()).toBe(3);
  off();
});

test('LAN hints survive a missing ICE API but cannot follow a fallback or a replacement connection', async () => {
  const first = directConnection();
  const client = new ResourcePeer();
  client.configure(1, {stun:'', previews:'', fallback:'wss'});
  const pc = await client.connect();
  const stale = first.ready.onmessage!;
  first.hint('lan');
  expect(routeLabels(client.route()!).short).toBe('局域网直连');
  client.lost(pc);
  expect(client.route()).toBeUndefined();
  const site = await client.connect();
  client.online(site);
  stale({data:'lan'});
  expect(client.route()).toEqual({transport:'wss'});
  expect(first.close).toHaveBeenCalledOnce();
  const second = directConnection(Object.assign(new EventTarget(), {
    getSelectedCandidatePair() { throw Error('unavailable'); },
  }));
  const observed: string[] = [];
  second.ready.send.mockImplementationOnce(() => {
    second.hint('lan');
    observed.push(routeLabels(client.route()!).short);
  });
  await client.retryDirect();
  expect(observed).toEqual(['网站转发']);
  expect(client.route()).toEqual({transport:'webrtc', network:'lan'});
  stale({data:'tailscale'});
  expect(routeLabels(client.route()!).status).toBe('已连接一体机 · 局域网直连');
  client.close();
});

test('a download beginning during a probe retains the site link and discards the new hint', async () => {
  vi.stubGlobal('RTCPeerConnection', undefined);
  const client = new ResourcePeer();
  client.configure(1, {stun:'', previews:'', fallback:'wss'});
  const site = await client.connect();
  if (!(site instanceof SiteConnection)) throw Error('expected site fallback');
  client.online(site);
  const probe = directConnection();
  const attempt = client.retryDirect();
  const release = site.hold();
  probe.ready.send.mockImplementationOnce(() => probe.hint('lan'));
  await expect(attempt).rejects.toThrow('下载');
  expect(probe.close).toHaveBeenCalledOnce();
  expect(await client.connect()).toBe(site);
  expect(site.connectionState).toBe('connected');
  expect(routeLabels(client.route()!).status).toBe('已通过网站转发');
  release();
  directConnection();
  await client.retryDirect();
  expect(client.route()).toEqual({transport:'webrtc'});
  client.close();
});

test.each([['srflx', 'host'], ['host', 'prflx'], ['relay', 'host']])(
  'a LAN hint cannot override a selected %s / %s pair', async (local, remote) => {
    const ice = Object.assign(new EventTarget(), {
      getSelectedCandidatePair: () => ({local:{type:local}, remote:{type:remote}}),
    });
    const {hint} = directConnection(ice);
    const client = new ResourcePeer();
    client.configure(1, {stun:'', previews:''});
    await client.connect();
    hint('lan');
    expect(client.route()).toEqual({transport:'webrtc'});
    client.close();
  },
);

test.each(['lan', 'tailscale'])('a selected pair change expires %s without reconnecting', async network => {
  let candidate = 'first';
  const ice = Object.assign(new EventTarget(), {
    getSelectedCandidatePair: () => ({local:{candidate, type:'host'}, remote:{candidate:'remote', type:'host'}}),
  });
  const {ready, hint, open} = directConnection(ice);
  const client = new ResourcePeer();
  client.configure(1, {stun:'', previews:''});
  const pc = await client.connect();
  const delayed = ready.onmessage!;
  hint(network);
  ice.dispatchEvent(new Event('selectedcandidatepairchange'));
  expect(client.route()).toEqual({transport:'webrtc', network});
  candidate = 'second';
  ice.dispatchEvent(new Event('selectedcandidatepairchange'));
  delayed({data:network});
  expect(client.route()).toEqual({transport:'webrtc'});
  expect(await client.connect()).toBe(pc);
  expect(open).toHaveBeenCalledOnce();
  client.close();
});

test('an in-flight network hint cannot label a newly selected pair before its change event', async () => {
  let candidate = 'first';
  const ice = Object.assign(new EventTarget(), {
    getSelectedCandidatePair: () => ({local:{candidate, type:'host'}, remote:{candidate:'remote', type:'host'}}),
  });
  const {hint} = directConnection(ice);
  const client = new ResourcePeer();
  client.configure(1, {stun:'', previews:''});
  await client.connect();
  candidate = 'next';
  hint('lan');
  expect(client.route()).toEqual({transport:'webrtc'});
  client.close();
});

test.each([
  {title:'malformed control', frames:['{']},
  {title:'wrong gzip type', frames:[JSON.stringify({status:200, gzip:'yes', size:3})]},
  {title:'null header', frames:['null']},
  {title:'invalid trailer', frames:[header, bytes('abc').buffer, JSON.stringify({done:'3', sha256:hash('abc')})]},
])('invalid frames report protocol failures without replaying the request ($title)', async ({frames}) => {
  const {client, dc} = provider(frames);
  await expect(client.buffer('/demo')).rejects.toMatchObject({_tag:'ProtocolError', reason:'format'});
  expect(dc.send).toHaveBeenCalledOnce();
  expect(dc.close).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test('zero-size Go replies may omit size and streamed replies may use an unknown size', async () => {
  const empty = provider([JSON.stringify({status:200, done:0}), JSON.stringify({done:0, sha256:hash('')})]);
  await expect(empty.client.buffer('/empty', {expected:0})).resolves.toHaveProperty('byteLength', 0);
  const streamed = provider([JSON.stringify({status:200, size:-1}), bytes('abc').buffer, finish]);
  await expect(streamed.client.buffer('/archive', {limit:3})).resolves.toHaveProperty('byteLength', 3);
});

test('closing a peer interrupts a waiting file even without a native close event', async () => {
  const {client, dc} = provider([]);
  const write = vi.fn();
  const read = client.receive('/demo', write);
  await vi.waitFor(() => expect(dc.send).toHaveBeenCalledOnce());
  const detached = dc.onmessage;
  client.close();
  await expect(read).rejects.toMatchObject({name:'AbortError'});
  detached?.({data:header});
  detached?.({data:bytes('abc').buffer});
  expect(write).not.toHaveBeenCalled();
  expect(dc.onmessage).toBeNull();
  expect(dc.close).toHaveBeenCalledOnce();
});

test('disposal aborts late signaling and cannot revive a fallback transport or account', async () => {
  const close = vi.fn();
  let resolve!: (answer: Response) => void;
  const answer = new Promise<Response>(done => { resolve = done; });
  const request = vi.fn((_url: string, _init: RequestInit) => answer);
  vi.stubGlobal('fetch', request);
  const remote = vi.fn(async () => {});
  class SlowConnection {
    localDescription = {sdp:'local'};
    iceGatheringState = 'complete';
    createDataChannel = () => ({readyState:'connecting', close:vi.fn()});
    createOffer = async () => ({sdp:'local'});
    setLocalDescription = vi.fn(async () => {});
    setRemoteDescription = remote;
    addEventListener = vi.fn();
    removeEventListener = vi.fn();
    close = close;
  }
  vi.stubGlobal('RTCPeerConnection', SlowConnection);
  const client = new ResourcePeer();
  client.configure(1, {stun:'', previews:'', fallback:'wss'});
  const connecting = client.connect();
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  const signal = request.mock.calls[0][1].signal!;
  client.dispose();
  client.dispose();
  resolve(Response.json({type:'answer', sdp:'late'}));
  await expect(connecting).rejects.toThrow();
  expect(signal.aborted).toBe(true);
  expect(remote).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  expect(client.accountId).toBeUndefined();
  expect(client.snapshot()).toBe('idle');
  expect(client.viaSite()).toBe(false);
  client.configure(2, {stun:'', previews:''});
  await expect(client.connect()).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
});

test('an early upload rejection discards a pending slice without sending progress or data', async () => {
  const {client, dc} = provider([JSON.stringify({status:100}), JSON.stringify({status:413})]);
  let finish!: (data: ArrayBuffer) => void;
  const slice = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
  const arrayBuffer = vi.fn(() => slice);
  const upload = {size:3, slice:() => ({arrayBuffer})} as unknown as File;
  const progress = vi.fn();
  await expect(client.buffer('/cad', {upload, progress})).rejects.toMatchObject({code:413});
  expect(arrayBuffer).toHaveBeenCalledOnce();
  finish(bytes('abc').buffer);
  await slice;
  expect(dc.send).toHaveBeenCalledOnce();
  expect(dc.close).toHaveBeenCalledOnce();
  expect(progress).not.toHaveBeenCalled();
});
