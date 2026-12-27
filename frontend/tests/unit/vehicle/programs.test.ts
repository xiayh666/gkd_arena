import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {expect,test,vi} from 'vitest';
import type {Connection} from '@/downloads/connection';
import {
  localProgram,programSource,ProgramHost,programsLayer,VehiclePrograms,
} from '@/vehicle/programs';

const release = {id:'heavyctrl',version:'1.2.3',arch:'amd64' as const,size:3,
  sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  signer:'b'.repeat(32),signature:'c'.repeat(128)};
const manifest = new File([JSON.stringify(release)],'release.json');
const archive = new File(['abc'],'release.tar.gz');
const resourcePort = () => ({json:vi.fn<Connection['json']>(),bytes:vi.fn<Connection['bytes']>()});

test('local selection requires exactly one manifest and matching archive, independent of order',async()=>{
  const pair=await Effect.runPromise(localProgram([archive,manifest]));
  expect(pair.release).toEqual(release);
  expect(pair.archive).toBe(archive);
  for(const files of [[manifest],[manifest,manifest],[manifest,archive,archive],
    [manifest,new File(['ab'],'release.tar.gz')],[new File(['{}'],'other.json'),archive]]){
    await expect(Effect.runPromise(localProgram(files))).rejects.toThrow();
  }
});

test('local bytes never use the resource channel and corrupt data fails before transfer',async()=>{
  const port=resourcePort();
  const readWhole = vi.spyOn(archive,'arrayBuffer');
  const data=await Effect.runPromise(programSource(release,port,archive,vi.fn()));
  expect(data).toBe(archive);
  expect(readWhole).not.toHaveBeenCalled();
  readWhole.mockRestore();
  const corrupt=new File(['ab!'],'release.tar.gz');
  await expect(Effect.runPromise(programSource(release,port,corrupt,vi.fn()))).rejects.toThrow('摘要');
  expect(port.bytes).not.toHaveBeenCalled();
  expect(port.json).not.toHaveBeenCalled();
});

test('server packages use a digest-bound path with expected size and hash',async()=>{
  const port=resourcePort();
  port.bytes.mockReturnValue(Effect.succeed(new TextEncoder().encode('abc').buffer));
  await Effect.runPromise(programSource(release,port,undefined,vi.fn()));
  expect(port.bytes).toHaveBeenCalledExactlyOnceWith('/programs/heavyctrl-amd64-'+release.sha256+'.tar.gz',
    expect.objectContaining({expected:release.size,hash:release.sha256}));
});

test('a failed optional catalog query preserves the local choice without opening the Agent',async()=>{
  const resources=resourcePort();
  resources.json.mockReturnValue(Effect.fail(Error('403')));
  const attempted=vi.fn();
  const open=Effect.andThen(Effect.sync(attempted),Effect.fail(Error('unexpected device operation')));
  const layer=Layer.provide(programsLayer,Layer.succeed(ProgramHost,{open,resources,events:new EventTarget()}));
  await Effect.runPromise(Effect.provide(Effect.gen(function*(){
    const manager=yield* VehiclePrograms;
    expect(resources.json).not.toHaveBeenCalled();
    yield* manager.choose([archive,manifest]);
    yield* manager.catalog();
    expect(resources.json).toHaveBeenCalledExactlyOnceWith('/programs/index.json',{limit:256<<10});
    expect(yield* manager.snapshot).toMatchObject({local:release,error:expect.stringContaining('目录不可用')});
    expect(attempted).not.toHaveBeenCalled();
    expect(resources.bytes).not.toHaveBeenCalled();
  }),layer));
});
