import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { offlineMessage, ResourcePeer, peer } from '@/downloads/peer';
import { cancelIndex, loadIndex } from '@/downloads/browserIndex';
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

test('a cached browser manifest is scoped to the account and validated before use', async () => {
  const data = [
    { id: 'demo', name: 'Demo', category: '机器人', version: '1', files: [{ url: '/assets/robot.glb', sha256: hash('abc'), size: 3 }] },
  ];
  const raw = JSON.stringify(data);
  const cache = new Map<string, string>([
    ['arena-model-index-v1.112', raw],
    ['arena-model-index-v1.113', 'broken'],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (id: string) => cache.get(id),
    setItem: (id: string, s: string) => cache.set(id, s),
  });
  const load = vi.spyOn(peer, 'buffer').mockResolvedValue(bytes(raw).buffer);
  await expect(loadIndex(112, hash(raw))).resolves.toEqual(data);
  expect(load).not.toHaveBeenCalled();
  const left = loadIndex(113, hash(raw)),
    right = loadIndex(113, hash(raw));
  expect(left).toBe(right);
  await expect(left).resolves.toEqual(data);
  expect(load).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledWith('/browser-index', { hash: hash(raw), limit: 2 * 1024 * 1024, signal: expect.any(AbortSignal) });
  expect(cache.get('arena-model-index-v1.113')).toBe(raw);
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

test('retry abandons a stalled index and starts a fresh direct read', async () => {
  const valid = [{ id: 'demo', name: 'Demo', category: '机器人', version: '1', files: [{ url: '/assets/robot.glb', size: 3, sha256: hash('abc') }] }];
  const raw = JSON.stringify(valid);
  const load = vi.spyOn(peer, 'buffer')
    .mockImplementationOnce((_path, options) => new Promise((_, reject) => {
      options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason));
    }))
    .mockResolvedValueOnce(bytes(raw).buffer);
  const first = loadIndex(114, hash(raw));
  cancelIndex();
  const next = loadIndex(114, hash(raw));
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  await expect(next).resolves.toEqual(valid);
  expect(load).toHaveBeenCalledTimes(2);
  expect(fetch).not.toHaveBeenCalled();
});

test('startup advances when signaling and the ready channel actually complete', async () => {
  const ready = { readyState: 'open', send: vi.fn(), close: vi.fn(), onmessage: undefined as ((event: { data: string }) => void) | undefined };
  class TestConnection {
    localDescription = { sdp: 'local' };
    iceGatheringState = 'complete';
    createDataChannel = () => ready;
    createOffer = async () => this.localDescription;
    setLocalDescription = vi.fn(async()=>{});
    setRemoteDescription = vi.fn(async()=>{});
    addEventListener = vi.fn();
    removeEventListener = vi.fn();
    close = vi.fn();
  }
  vi.stubGlobal('RTCPeerConnection', TestConnection);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ type: 'answer', sdp: 'remote' })));
  const client = new ResourcePeer();
  client.configure(1, { stun: '', previews: '' });
  const stages: number[] = [];
  const off = client.subscribe(() => stages.push(client.openingStep()));
  await client.connect();
  expect(stages).toEqual([3, 4, 5]);
  expect(ready.send).toHaveBeenCalledWith('ok');
  expect(client.viaTailscale()).toBe(false);
  ready.onmessage?.({ data: 'tailscale' });
  expect(client.viaTailscale()).toBe(true);
  client.close();
  ready.onmessage?.({ data: 'tailscale' });
  expect(client.viaTailscale()).toBe(false);
  expect(client.openingStep()).toBe(3);
  off();
});
