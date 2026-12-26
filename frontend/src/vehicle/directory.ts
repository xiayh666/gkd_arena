import * as Context from 'effect/Context';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import * as Layer from 'effect/Layer';
import type * as Scope from 'effect/Scope';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {validateDevice, type Nuc} from './registry';

// Only opaque device identifiers and public device metadata are published.
// The operator's input goes directly to the local write, never into a snapshot.
export interface DirectoryPorts {
  readonly list: Effect.Effect<Nuc[], Error>;
  readonly bindings: Effect.Effect<ReadonlyMap<string, string>, Error>;
  watch(reload: () => void): Effect.Effect<void, never, Scope.Scope>;
  bind(robot: string, id: string): Effect.Effect<void, Error>;
  save(entry: Nuc, input: string, previous?: Nuc): Effect.Effect<Nuc, Error>;
  remove(device: Nuc): Effect.Effect<void, Error>;
}
export class DirectoryHost extends Context.Service<DirectoryHost, DirectoryPorts>()('arena/DirectoryHost') {}
export class DeviceIssue extends Data.TaggedError('DeviceIssue')<{
  readonly operation: 'list' | 'bind' | 'save' | 'remove';
  readonly message: string;
}> {}

export interface DirectorySnapshot {
  readonly devices: Nuc[];
  readonly bindings: ReadonlyMap<string, string>;
  readonly loading: boolean;
  readonly writing?: 'save' | 'remove';
  readonly error?: DeviceIssue;
  readonly bindingError?: DeviceIssue;
}
export const emptyDirectory: DirectorySnapshot = {devices:[], bindings:new Map(), loading:true};

const makeDirectory = Effect.gen(function*() {
  const host = yield* DirectoryHost;
  const state = yield* SubscriptionRef.make(emptyDirectory);
  const current = () => SubscriptionRef.getUnsafe(state);
  const patch = (values: Partial<DirectorySnapshot>) =>
    SubscriptionRef.update(state, before => ({...before, ...values}));
  const read = yield* FiberHandle.makeRuntime<never>();
  let closed = false, writing = false;
  const reload = Effect.fn('Vehicle.reloadDevices')(function*() {
    if (closed || writing) return;
    const devices = yield* Effect.result(host.list);
    if (devices._tag === 'Failure') {
      // A failed refresh cannot attest that a previously selected device is
      // still bound. Retire its connection until the registry recovers.
      yield* SubscriptionRef.set(state, {...emptyDirectory, loading:false,
        error:new DeviceIssue({operation:'list', message:'无法读取本机设备，请允许浏览器使用 IndexedDB。'})});
      return;
    }
    const bindings = yield* Effect.result(host.bindings);
    yield* patch({devices:devices.success, loading:false, error:undefined,
      bindings:bindings._tag === 'Success' ? bindings.success : new Map(),
      bindingError:bindings._tag === 'Failure'
        ? new DeviceIssue({operation:'bind', message:'浏览器无法读取设备关联。'}) : undefined});
  });
  const refresh = () => { if (!closed && !writing) read(reload()); };
  const bind = Effect.fn('Vehicle.bindDevice')(function*(robot: string, id: string) {
    if (closed || writing || current().loading || current().error) return;
    if (id && !current().devices.some(d => d.id === id))
      return yield* patch({bindingError:new DeviceIssue({operation:'bind', message:'设备已更改，请重新选择。'})});
    const result = yield* Effect.result(host.bind(robot, id));
    if (result._tag === 'Failure')
      return yield* patch({bindingError:new DeviceIssue({operation:'bind', message:'浏览器无法保存设备关联。'})});
    const bindings = new Map(current().bindings);
    bindings.set(robot, id);
    yield* patch({bindings, bindingError:undefined});
  });
  const write = <A>(operation: 'save' | 'remove', work: Effect.Effect<A, Error>) => Effect.suspend(() => {
    if (closed || writing) return Effect.interrupt;
    if (current().loading || current().error)
      return Effect.fail(new DeviceIssue({operation, message:'请先重新读取本机设备。'}));
    writing = true;
    read(Effect.void);
    return Effect.andThen(patch({writing:operation}), work).pipe(
      Effect.mapError(error => new DeviceIssue({operation, message:error.message || '设备变更失败。'})),
      Effect.ensuring(Effect.gen(function*() {
        writing = false;
        yield* patch({writing:undefined});
        refresh();
      })),
    );
  });
  const changed = (device: Nuc) =>
    !current().devices.some(row => row.id === device.id && row.revision === device.revision);
  const save = (entry: Nuc, input: string, previous?: Nuc) => write('save', Effect.gen(function*() {
    const device = {...entry, name:entry.name.trim(), user:entry.user.trim(), host:entry.host.trim()};
    const issue = validateDevice(device);
    if (issue) return yield* Effect.fail(Error(issue));
    if (previous ? previous.id !== device.id || changed(previous) : current().devices.some(d => d.id === device.id))
      return yield* Effect.fail(Error('设备已更改，请重新选择。'));
    if (current().devices.some(row => row.id !== device.id && row.name === device.name))
      return yield* Effect.fail(Error('已有同名 NUC，请更换名称'));
    const saved = yield* host.save(device, input, previous);
    // A subsequent bind may run before a full IndexedDB refresh completes.
    const devices = [...current().devices.filter(row => row.id !== saved.id), saved]
      .sort((a,b) => a.name.localeCompare(b.name));
    yield* patch({devices});
    return saved;
  }));
  const remove = (device: Nuc) => write('remove', Effect.gen(function*() {
    if (changed(device)) return yield* Effect.fail(Error('设备已更改，请重新选择。'));
    yield* host.remove(device);
    yield* patch({devices:current().devices.filter(row => row.id !== device.id)});
  }));
  yield* Effect.addFinalizer(() => Effect.sync(() => { closed = true; }));
  yield* host.watch(refresh);
  refresh();
  return {changes:SubscriptionRef.changes(state), snapshot:SubscriptionRef.get(state), bind, save, remove};
});
export class DeviceDirectory extends Context.Service<DeviceDirectory, Effect.Success<typeof makeDirectory>>()('arena/DeviceDirectory') {}
export const directoryLayer = Layer.effect(DeviceDirectory, makeDirectory);
