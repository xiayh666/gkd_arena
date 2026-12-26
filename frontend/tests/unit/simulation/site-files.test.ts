import {afterEach, expect, test, vi} from 'vitest';
import type {FileStore} from '@/downloads/storage';
import {peer} from '@/downloads/peer';
import {ProjectModules,workerURL} from '@/simulation/site-files';

// sha256("abc"). No private generated files are needed by CI.
vi.mock('../../../../deploy/site/simulation.json',()=>({default:{
  controllers:{},workers:{mujoco:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'},
  sizes:{mujoco:3},
}}));
vi.mock('@/downloads/peer',()=>({peer:{accountId:37,buffer:vi.fn()}}));

const bytes = ()=>new TextEncoder().encode('abc').buffer;
function store(file?:Blob):FileStore {
  return {keys:vi.fn(),remove:vi.fn(),get:vi.fn(async()=>file),put:vi.fn(async(_,blob)=>{file=blob;})};
}
afterEach(()=>vi.resetAllMocks());

test('deduplicates a module, then reuses the verified account cache after reopening',async()=>{
  const files=store();
  vi.mocked(peer.buffer).mockResolvedValue(bytes());
  const project=new ProjectModules(37,files);
  expect(workerURL('mujoco')).toMatch(/^\/site-app\/arena-init-mujoco-[a-f0-9]{64}\.js$/);
  const [a,b]=await Promise.all([project.load('mujoco'),project.load('mujoco')]);
  expect(a).toBe(b);
  expect(await a.text()).toBe('abc');
  project.close();
  const next=new ProjectModules(37,files);
  expect(await (await next.load('mujoco')).text()).toBe('abc');
  expect(peer.buffer).toHaveBeenCalledTimes(1);
  expect(peer.buffer).toHaveBeenCalledWith(expect.stringMatching(/^\/engines\/arena-mujoco-.*\.js$/),
    expect.objectContaining({hash:expect.stringMatching(/^ba7816/),expected:3}));
  next.close();
});

test('rejects a different account and repairs same-size corruption without HTTP fallback',async()=>{
  const files=store(new Blob(['bad']));
  await expect(new ProjectModules(23,files).load('mujoco')).rejects.toThrow('重新打开');
  expect(files.get).not.toHaveBeenCalled();
  vi.mocked(peer.buffer).mockRejectedValueOnce(Error('permission denied')).mockResolvedValueOnce(bytes());
  const project=new ProjectModules(37,files);
  await expect(project.load('mujoco')).rejects.toThrow('permission denied');
  expect(files.put).not.toHaveBeenCalled();
  expect(await (await project.load('mujoco')).text()).toBe('abc');
  expect(files.put).toHaveBeenCalledTimes(1);
  project.close();
});

test('keeps one in-memory copy when storage is unavailable and aborts on exit',async()=>{
  const files=store();
  vi.mocked(files.get).mockRejectedValue(Error('unavailable'));
  vi.mocked(files.put).mockRejectedValue(Error('full'));
  vi.mocked(peer.buffer).mockResolvedValue(bytes());
  const project=new ProjectModules(37,files);
  await project.load('mujoco');
  await project.load('mujoco');
  expect(peer.buffer).toHaveBeenCalledTimes(1);
  const signal=vi.mocked(peer.buffer).mock.calls[0][1]?.signal;
  project.close();
  expect(signal?.aborted).toBe(true);
  await expect(project.load('mujoco')).rejects.toThrow();
});

test('closing a project discards a transfer that resolves after cancellation', async () => {
  const files = store();
  const project = new ProjectModules(37, files);
  let finish!: (data: ArrayBuffer) => void;
  const transfer = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
  const started = new Promise<void>(resolve => {
    vi.mocked(peer.buffer).mockImplementationOnce(() => {
      resolve();
      return transfer;
    });
  });

  const pending = project.load('mujoco');
  await started;
  project.close();
  finish(bytes());

  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(files.put).not.toHaveBeenCalled();
});
