import { afterEach, expect, test, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { cardBytes, devicePreview } from '@/downloads/devicePreview';
import { downloads } from '@/downloads/library';
import { peer } from '@/downloads/peer';
import { loadIndex, cancelIndex } from '@/downloads/browserIndex';
import type { FileStore } from '@/downloads/storage';

vi.mock('@/downloads/peer', async (load) => ({ ...await load<typeof import('@/downloads/peer')>(), hosted: true }));

const data = new TextEncoder().encode('test model with a known digest');
const file = { url: '/device-previews/motor.glb', size: data.byteLength, sha256: bytesToHex(sha256(data)) };
function store(): FileStore {
  const files = new Map<string, Blob>();
  return {
    get: async (hash) => files.get(hash),
    put: async (hash, blob) => { files.set(hash, blob); },
    keys: async () => [...files.keys()],
    remove: async (keys) => { keys.forEach((key) => files.delete(key)); },
  };
}

afterEach(() => {
  cancelIndex();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('cards share an in-flight verified preview and reuse the per-user cache', async () => {
  const cache = store();
  const load = vi.spyOn(peer, 'buffer').mockResolvedValue(data.buffer);
  const first = new AbortController(), second = new AbortController();
  const a = cardBytes(file, cache, first.signal), b = cardBytes(file, cache, second.signal);
  first.abort();
  await expect(a).rejects.toMatchObject({ name: 'AbortError' });
  await expect(b).resolves.toEqual(data.buffer);
  await expect(cardBytes(file, cache, second.signal)).resolves.toEqual(data.buffer);
  expect(load).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledWith(file.url, { expected: file.size, hash: file.sha256, signal: expect.any(AbortSignal) });
  await cache.put(file.sha256, new Blob([new Uint8Array(file.size)]));
  await expect(cardBytes(file, cache, second.signal)).resolves.toEqual(data.buffer);
  expect(load).toHaveBeenCalledTimes(2);
});

test('a missing or failed preview never requests the full model or falls back to HTTP', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const load = vi.spyOn(peer, 'buffer').mockRejectedValue(Error('offline'));
  const asset = { ...file, url: '/assets/devices/motor.glb', sha256: '1'.repeat(64) };
  const lookup = vi.spyOn(downloads, 'asset').mockReturnValue(asset);
  const { signal } = new AbortController();
  await expect(devicePreview(asset.url, signal)).resolves.toBeUndefined();
  expect(load).not.toHaveBeenCalled();
  lookup.mockReturnValue({ ...asset, preview: file });
  await expect(devicePreview(asset.url, signal)).rejects.toThrow('offline');
  expect(load).toHaveBeenCalledTimes(1);
  expect(load.mock.calls[0][0]).toBe(file.url);
  expect(fetch).not.toHaveBeenCalled();
});

test('each preview must be small and match the declared device name', async () => {
  const buffer = vi.spyOn(peer, 'buffer');
  for (const preview of [file, { ...file, size: 524289 }, { ...file, url: '/assets/devices/motor.glb' },
    { ...file, url: '/device-previews/other.glb' }, { ...file, sha256: 'invalid' }]) {
    const raw = new TextEncoder().encode(JSON.stringify([{
      id: 'devices', name: 'Device', category: '设备', version: '1', files: [{ ...file, url: '/assets/devices/motor.glb', preview }],
    }]));
    buffer.mockResolvedValue(raw.buffer);
    const index = loadIndex(650, bytesToHex(sha256(raw)));
    if (preview === file) await expect(index).resolves.toHaveLength(1);
    else await expect(index).rejects.toThrow('网页资源清单无效');
  }
});
