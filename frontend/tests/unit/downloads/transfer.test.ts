import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {expect, test, vi} from 'vitest';
import {Notices, noticesLayer} from '@/core/notices';
import {fromPromise} from '@/core/tasks';
import {ResourceLink, connectionFor, type Connection} from '@/downloads/connection';
import {ResourcePeer} from '@/downloads/peer';
import {ResourceSaves, SaveDestination, saveResource, savesLayer, type SaveRequest} from '@/downloads/transfer';

const request: SaveRequest = {
  name:'测试件', filename:'part.glb', path:'/api/library/resources/arm/files/part.glb?revision=r1',
  size:3, hash:'a'.repeat(64),
};
function services(receive: Connection['receive']) {
  const save = vi.fn((_data: Blob, _filename: string) => Effect.void);
  const link = {...connectionFor(new ResourcePeer()), receive};
  const inputs = Layer.mergeAll(
    Layer.succeed(ResourceLink, link), Layer.succeed(SaveDestination, {save}), noticesLayer,
  );
  return {save, runtime: ManagedRuntime.make(Layer.provideMerge(savesLayer, inputs))};
}

test('foreground save discards the failed link prefix and emits exactly one complete file', async () => {
  const {save, runtime} = services((path, write, options) => Effect.sync(() => {
    expect(path).toBe(request.path);
    expect(options).toMatchObject({expected:3, hash:request.hash});
    write(new Uint8Array([9]));
    options!.restart!();
    write(new Uint8Array([1, 2, 3]));
    return 3;
  }));
  try {
    await runtime.runPromise(saveResource(request, vi.fn()));
    expect(save).toHaveBeenCalledOnce();
    const [blob, name] = save.mock.calls[0];
    expect(name).toBe(request.filename);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  } finally {
    await runtime.dispose();
  }
});

test('an incomplete ZIP never reaches the save destination', async () => {
  const {save, runtime} = services((_path, write) => Effect.sync(() => {
    write(new Uint8Array(22));
    return 22;
  }));
  try {
    await expect(runtime.runPromise(saveResource({...request, archive:true}, vi.fn())))
      .rejects.toMatchObject({_tag:'InvalidArchive'});
    expect(save).not.toHaveBeenCalled();
  } finally {
    await runtime.dispose();
  }
});

test('replacement, cancel and service disposal stop transfers without late progress or false success', async () => {
  const active: {signal: AbortSignal; publish: (n: number) => void}[] = [];
  const {save, runtime} = services((_path, _write, options) => fromPromise(signal => {
    active.push({signal, publish: options!.progress!});
    return new Promise<never>(() => {});
  }));
  try {
    const owner = await runtime.runPromise(ResourceSaves);
    expect(active).toHaveLength(0);
    await runtime.runPromise(owner.start(request));
    active[0].publish(1);
    expect((await runtime.runPromise(owner.snapshot))?.done).toBe(1);
    await runtime.runPromise(owner.start({...request, name:'另一个文件'}));
    expect(active[0].signal.aborted).toBe(true);
    active[0].publish(0);
    expect((await runtime.runPromise(owner.snapshot))?.file.name).toBe('另一个文件');
    await runtime.runPromise(owner.cancel);
    expect(active[1].signal.aborted).toBe(true);
    active[1].publish(2);
    expect(await runtime.runPromise(owner.snapshot)).toBeUndefined();
    expect(await runtime.runPromise(Effect.flatMap(Notices, service => service.snapshot))).toEqual([]);
    await runtime.runPromise(owner.start(request));
  } finally {
    await runtime.dispose();
  }
  expect(active[2].signal.aborted).toBe(true);
  expect(save).not.toHaveBeenCalled();
});
