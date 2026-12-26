import * as Effect from 'effect/Effect';
import {afterEach, expect, test, vi} from 'vitest';
import type {FileStore} from '@/downloads/storage';
import type {Connection} from '@/downloads/connection';
import {ProjectModules,workerURL} from '@/simulation/site-files';

// sha256("abc"). No private generated files are needed by CI.
vi.mock('../../../../deploy/site/simulation.json',()=>({default:{
  controllers:{},workers:{mujoco:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'},
  sizes:{mujoco:3},
}}));
const resources={accountId:37, bytes:vi.fn<Connection['bytes']>()};

const bytes = ()=>new TextEncoder().encode('abc').buffer;
function store(file?:Blob):FileStore {
  return {keys:vi.fn(),remove:vi.fn(),get:vi.fn(async()=>file),put:vi.fn(async(_,blob)=>{file=blob;})};
}
afterEach(()=>vi.resetAllMocks());

test('deduplicates a module, then reuses the verified account cache after reopening',async()=>{
  const files=store();
  resources.bytes.mockReturnValue(Effect.succeed(bytes()));
  const project=new ProjectModules(resources,37,files);
  expect(workerURL('mujoco')).toMatch(/^\/site-app\/arena-init-mujoco-[a-f0-9]{64}\.js$/);
  const [a,b]=await Promise.all([project.load('mujoco'),project.load('mujoco')]);
  expect(a).toBe(b);
  expect(await a.text()).toBe('abc');
  project.close();
  const next=new ProjectModules(resources,37,files);
  expect(await (await next.load('mujoco')).text()).toBe('abc');
  expect(resources.bytes).toHaveBeenCalledTimes(1);
  expect(resources.bytes).toHaveBeenCalledWith(expect.stringMatching(/^\/engines\/arena-mujoco-.*\.js$/),
    expect.objectContaining({hash:expect.stringMatching(/^ba7816/),expected:3}));
  next.close();
});

test('rejects a different account and repairs same-size corruption without HTTP fallback',async()=>{
  const files=store(new Blob(['bad']));
  await expect(new ProjectModules(resources,23,files).load('mujoco')).rejects.toThrow('重新打开');
  expect(files.get).not.toHaveBeenCalled();
  resources.bytes.mockReturnValueOnce(Effect.fail(Error('permission denied'))).mockReturnValueOnce(Effect.succeed(bytes()));
  const project=new ProjectModules(resources,37,files);
  await expect(project.load('mujoco')).rejects.toThrow('permission denied');
  expect(files.put).not.toHaveBeenCalled();
  expect(await (await project.load('mujoco')).text()).toBe('abc');
  expect(files.put).toHaveBeenCalledTimes(1);
  project.close();
});

test('keeps one in-memory copy when storage is unavailable and revokes it on exit',async()=>{
  const files=store();
  vi.mocked(files.get).mockRejectedValue(Error('unavailable'));
  vi.mocked(files.put).mockRejectedValue(Error('full'));
  resources.bytes.mockReturnValue(Effect.succeed(bytes()));
  const project=new ProjectModules(resources,37,files);
  await project.load('mujoco');
  await project.load('mujoco');
  expect(resources.bytes).toHaveBeenCalledTimes(1);
  project.close();
  await expect(project.load('mujoco')).rejects.toThrow();
});

test('closing a project discards a transfer that resolves after cancellation', async () => {
  const files = store();
  const project = new ProjectModules(resources, 37, files);
  let finish!: (data: ArrayBuffer) => void;
  const transfer = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
  const started = new Promise<AbortSignal>(resolve => {
    resources.bytes.mockReturnValueOnce(Effect.promise(signal => {
      resolve(signal);
      return transfer;
    }));
  });

  const pending = project.load('mujoco');
  const signal=await started;
  project.close();
  finish(bytes());

  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(signal?.aborted).toBe(true);
  expect(files.put).not.toHaveBeenCalled();
});

test('memory hits and cache reads cannot outlive their account',async()=>{
  const link={accountId:37,bytes:vi.fn(() => Effect.succeed(bytes()))};
  const files=store(new Blob([bytes()]));
  const project=new ProjectModules(link,37,files);
  await project.load('mujoco');
  link.accountId=38;
  await expect(project.load('mujoco')).rejects.toThrow('重新打开');
  project.close();
  link.accountId=37;
  const next=new ProjectModules(link,37,files);
  vi.mocked(files.get).mockImplementationOnce(async()=>{
    link.accountId=38;
    return new Blob([bytes()]);
  });
  await expect(next.load('mujoco')).rejects.toThrow('重新打开');
  expect(link.bytes).not.toHaveBeenCalled();
  next.close();
});
