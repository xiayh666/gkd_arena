import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Stream from 'effect/Stream';
import {expect, test} from 'vitest';
import {catalogUpdatesLayer} from '@/application/catalog';
import {WorkspaceTransport} from '@/core/http';
import {Notices, noticesLayer} from '@/core/notices';
import type {DeviceModelEntry} from '@/devices/device-models';
import {DeviceLibrarySession, deviceLibraryLayer} from '@/devices/session';

const motor: DeviceModelEntry = {
  definition:{
    name:'Custom', protocol:'test', command_mode:'velocity', command_limit:10, reduction:2,
    torque_nm_at_limit:null, parameter_source:'test', parameters:{},
  },
  revision:'r1', read_only:false,
};
const newMotor = {...motor, definition:{...motor.definition, name:'Other'}};
const updated = {...motor, revision:'r2', definition:{...motor.definition, reduction:3}};
const protocol = {
  id:'test', name:'测试', command_mode:'velocity', command_unit:'rad/s', fields:[], example:motor.definition,
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {status});
const initial = (path: string) => path.endsWith('device-protocols')
  ? json({protocols:[protocol]}) : json({models:[motor]});
function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>(finish => { resolve = finish; });
  return {promise, resolve};
}

type Session = DeviceLibrarySession['Service'];
type Snapshot = Effect.Success<Session['snapshot']>;
function services(send: WorkspaceTransport['Service']['send']) {
  const inputs = Layer.mergeAll(noticesLayer, catalogUpdatesLayer, Layer.succeed(WorkspaceTransport, {send}));
  return ManagedRuntime.make(Layer.provideMerge(deviceLibraryLayer, inputs));
}
const notices = Effect.flatMap(Notices, queue => queue.snapshot);
const until = (session: Session, ready: (state: Snapshot) => boolean) =>
  Stream.runHead(Stream.filter(session.changes, ready));
const loaded = (session: Session) => until(session, state => !!state.entries && !!state.schemas.length);

test('the directory opens independently of protocol metadata and retries metadata even with a dirty draft', async () => {
  const schemas = deferred<Response>();
  let lists = 0, reads = 0;
  const runtime = services(async path => {
    if (path.endsWith('device-protocols')) {
      if (++reads === 1) return schemas.promise;
    } else lists++;
    return initial(path);
  });
  try {
    const session = await runtime.runPromise(DeviceLibrarySession);
    await runtime.runPromise(until(session, state => !!state.entries));
    expect(reads).toBe(1);
    expect((await runtime.runPromise(session.snapshot)).schemas).toEqual([]);
    schemas.resolve(json({protocols:[{...protocol, fields:[{key:'x', kind:'integer', label:'x', min:0, max:'bad'}]}]}));
    const queue = await runtime.runPromise(Notices);
    await runtime.runPromise(Stream.runHead(Stream.filter(queue.changes, items => items.length > 0)));
    await runtime.runPromise(session.refresh(true));
    await runtime.runPromise(loaded(session));
    expect(lists).toBe(1);
    expect(reads).toBe(2);
    expect(await runtime.runPromise(notices)).toMatchObject([
      {severity:'error', message:expect.stringContaining('协议定义响应无效')},
      {severity:'info', message:expect.stringContaining('草稿已保留')},
    ]);
  } finally {
    await runtime.dispose();
  }
});

test('a failed first read can recover and unchanged model revisions still refresh details', async () => {
  let offline = true;
  const runtime = services(async path => offline && path.endsWith('device-models')
    ? json({message:'offline'}, 503) : initial(path));
  try {
    const session = await runtime.runPromise(DeviceLibrarySession);
    await runtime.runPromise(until(session, state => !!state.loadError));
    expect((await runtime.runPromise(session.snapshot)).loadError).toBe('offline');
    offline = false;
    await runtime.runPromise(session.refresh());
    await runtime.runPromise(loaded(session));
    const before = await runtime.runPromise(session.snapshot);
    expect(before.loadError).toBeUndefined();
    expect(await runtime.runPromise(session.reload)).toEqual([motor]);
    expect((await runtime.runPromise(session.snapshot)).detailsRevision).toBe(before.detailsRevision + 1);
  } finally {
    await runtime.dispose();
  }
});

test('creation retires a slow list and reserves the only write before a repeated click', async () => {
  const stale = deferred<Response>(), sent = deferred<void>(), receipt = deferred<Response>();
  let lists = 0, writes = 0;
  let signal: AbortSignal | undefined;
  const runtime = services(async (path, init) => {
    if (init?.method === 'PUT') {
      writes++;
      sent.resolve();
      return receipt.promise;
    }
    if (path.endsWith('device-models') && ++lists > 1) {
      signal = init!.signal!;
      return stale.promise;
    }
    return initial(path);
  });
  try {
    const session = await runtime.runPromise(DeviceLibrarySession);
    await runtime.runPromise(loaded(session));
    await runtime.runPromise(session.refresh());
    const create = runtime.runPromise(session.create(newMotor.definition));
    await sent.promise;
    expect(signal?.aborted).toBe(true);
    expect(await runtime.runPromise(session.create(newMotor.definition))).toBeUndefined();
    await runtime.runPromise(session.refresh());
    expect(lists).toBe(2);
    expect(writes).toBe(1);
    await runtime.runPromise(session.saved(updated));
    receipt.resolve(json(newMotor));
    expect(await create).toEqual(newMotor);
    stale.resolve(json({models:[motor]}));
    expect(await runtime.runPromise(session.snapshot)).toMatchObject({entries:[updated, newMotor], busy:false});
  } finally {
    await runtime.dispose();
  }
});

test('an acknowledged edit fences a slow explicit reload and survives a full restore response', async () => {
  const reading = deferred<void>(), restoring = deferred<void>();
  const list = deferred<Response>(), restore = deferred<Response>();
  let reads = 0;
  const runtime = services(async path => {
    if (path.endsWith('restore-builtins')) {
      restoring.resolve();
      return restore.promise;
    }
    if (path.endsWith('device-models') && ++reads > 1) {
      reading.resolve();
      return list.promise;
    }
    return initial(path);
  });
  try {
    const session = await runtime.runPromise(DeviceLibrarySession);
    await runtime.runPromise(loaded(session));
    const reloading = runtime.runPromise(session.reload);
    await reading.promise;
    await runtime.runPromise(session.saved(updated));
    list.resolve(json({models:[motor]}));
    expect(await reloading).toBeUndefined();
    expect((await runtime.runPromise(session.snapshot)).entries).toEqual([updated]);
    const restoringModels = runtime.runPromise(session.restore);
    await restoring.promise;
    const latest = {...updated, revision:'r3'};
    await runtime.runPromise(session.saved(latest));
    const builtin = {...newMotor, read_only:true};
    restore.resolve(json({models:[updated, builtin]}));
    await restoringModels;
    expect((await runtime.runPromise(session.snapshot)).entries).toEqual([latest, builtin]);
  } finally {
    await runtime.dispose();
  }
});

test('a stale deletion confirmation and a negative receipt both leave the catalog intact', async () => {
  const deletions: string[] = [];
  const runtime = services(async (path, init) => {
    if (init?.method === 'DELETE') {
      deletions.push(JSON.parse(String(init.body)).revision);
      return json({deleted:deletions.length > 1});
    }
    if (path.endsWith('/details')) return json({history:[], usage:[], history_available:true, usage_available:true});
    return initial(path);
  });
  try {
    const session = await runtime.runPromise(DeviceLibrarySession);
    await runtime.runPromise(loaded(session));
    expect(await runtime.runPromise(session.inspect(motor))).toMatchObject({usage_available:true});
    await runtime.runPromise(session.saved(updated));
    expect(await runtime.runPromise(session.remove(motor))).toBeUndefined();
    expect(deletions).toEqual([]);
    expect(await runtime.runPromise(session.remove(updated))).toBeUndefined();
    expect(await runtime.runPromise(session.snapshot)).toMatchObject({entries:[updated], busy:false});
    expect(await runtime.runPromise(session.remove(updated))).toBe('Custom');
    expect(deletions).toEqual(['r2', 'r2']);
    await runtime.runPromise(session.saved(updated));
    expect((await runtime.runPromise(session.snapshot)).entries).toEqual([]);
    expect(await runtime.runPromise(notices)).toHaveLength(2);
  } finally {
    await runtime.dispose();
  }
});

test('closing the library aborts both outstanding reads', async () => {
  const requests: AbortSignal[] = [];
  const runtime = services((_path, init) => {
    requests.push(init!.signal!);
    return new Promise<never>(() => {});
  });
  try {
    await runtime.runPromise(DeviceLibrarySession);
    expect(requests).toHaveLength(2);
    expect(requests.every(request => !request.aborted)).toBe(true);
  } finally {
    await runtime.dispose();
  }
  expect(requests.every(request => request.aborted)).toBe(true);
});
