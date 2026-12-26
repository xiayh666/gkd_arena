import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import type {DeviceModel} from '../api';
import {CatalogUpdates} from '../application/catalog';
import {WorkspaceTransport} from '../core/http';
import {Notices} from '../core/notices';
import {deleteModel, details, models, protocols, restoreBuiltins, saveModel} from './catalog';
import type {DeviceModelEntry, ProtocolSchema} from './device-models';
import {newModelNameError} from './editing';

interface LibraryState {
  readonly entries?: DeviceModelEntry[];
  readonly schemas: ProtocolSchema[];
  readonly loadError?: string;
  readonly busy: boolean;
  readonly detailsRevision: number;
}
export const initialLibrary: LibraryState = {schemas:[], busy:false, detailsRevision:0};

function publish(state: LibraryState, entries: DeviceModelEntry[]): LibraryState {
  return {...state, entries, loadError:undefined, detailsRevision:state.detailsRevision + 1};
}

const make = Effect.gen(function*() {
  const transport = yield* WorkspaceTransport;
  const notices = yield* Notices;
  const state = yield* SubscriptionRef.make(initialLibrary);
  const snapshot = SubscriptionRef.get(state);
  const listing = yield* FiberHandle.make<void, never>();
  const definitions = yield* FiberHandle.make<void, never>();
  const loadProtocols = Effect.matchEffect(Effect.provideService(protocols, WorkspaceTransport, transport), {
    onSuccess: schemas => SubscriptionRef.update(state, current => ({...current, schemas})),
    onFailure: error => notices.post('协议加载失败：' + error.message, 'error'),
  });

  // Protocol availability and catalog availability are independent. Keep the
  // last valid catalog visible when a background read fails.
  const refresh = Effect.fn('DeviceLibrary.refresh')(function*(editing = false) {
    const before = yield* snapshot;
    if (!before.schemas.length) yield* FiberHandle.run(definitions, loadProtocols, {onlyIfMissing:true});
    if (editing) return yield* notices.post('本地修改尚未同步，草稿已保留');
    if (before.busy) return;
    yield* FiberHandle.run(listing, Effect.matchEffect(Effect.provideService(models, WorkspaceTransport, transport), {
      onSuccess: entries => SubscriptionRef.update(state, current =>
        current.busy || current.entries !== before.entries ? current : publish(current, entries)),
      onFailure: error => before.entries
        ? notices.post('设备型号加载失败：' + error.message, 'error')
        : SubscriptionRef.update(state, current => ({...current, loadError:error.message})),
    }));
  });

  // Reserve before sending any request. A repeated click cannot enqueue a
  // second write, and interrupting a command always releases its reservation.
  const reserve = SubscriptionRef.modify(state, (current): [DeviceModelEntry[] | undefined, LibraryState] =>
    current.busy || !current.entries ? [undefined, current] : [current.entries, {...current, busy:true}]);
  function command<A>(label: string, run: (entries: DeviceModelEntry[]) => Effect.Effect<A, Error, WorkspaceTransport>) {
    return Effect.acquireUseRelease(reserve, (entries): Effect.Effect<A | undefined> => {
      if (!entries) return Effect.succeed(undefined);
      return Effect.andThen(FiberHandle.clear(listing), () => run(entries)).pipe(
        Effect.provideService(WorkspaceTransport, transport),
        Effect.catch(error => Effect.as(notices.post(label + '：' + error.message, 'error'), undefined)),
      );
    }, entries => entries ? SubscriptionRef.update(state, current => ({...current, busy:false})) : Effect.void);
  }

  const create = Effect.fn('DeviceLibrary.create')(function*(definition: DeviceModel) {
    return yield* command('创建型号失败', entries => Effect.gen(function*() {
      const error = newModelNameError(definition.name, entries);
      if (error) return yield* Effect.fail(Error(error));
      const saved = yield* saveModel(definition, null);
      yield* SubscriptionRef.update(state, current => publish(current, [...current.entries!, saved]));
      return saved;
    }));
  });

  const inspect = Effect.fn('DeviceLibrary.inspect')(function*(entry: DeviceModelEntry) {
    return yield* command('无法查询使用情况', () => details(entry.definition.name));
  });

  const remove = Effect.fn('DeviceLibrary.remove')(function*(entry: DeviceModelEntry) {
    const {name} = entry.definition;
    return yield* command('删除型号失败', entries => Effect.gen(function*() {
      if (!entries.some(item => item.definition.name === name && item.revision === entry.revision))
        return yield* Effect.fail(Error('型号已变化，请重新确认'));
      yield* deleteModel(entry);
      yield* SubscriptionRef.update(state, current => publish(current,
        current.entries!.filter(item => item.definition.name !== name)));
      return name;
    }));
  });

  // The editor has its own revision writer. A save can finish while a read
  // is in flight. Retire that read and only change the matching existing row.
  const saved = Effect.fn('DeviceLibrary.saved')(function*(receipt: DeviceModelEntry) {
    yield* FiberHandle.clear(listing);
    yield* SubscriptionRef.update(state, current => {
      const entries = current.entries;
      if (!entries?.some(item => item.definition.name === receipt.definition.name)) return current;
      return publish(current, entries.map(item => item.definition.name === receipt.definition.name ? receipt : item));
    });
  });

  const reload = command('重新加载失败', before => Effect.gen(function*() {
    const entries = yield* models;
    return yield* SubscriptionRef.modify(state, (current): [DeviceModelEntry[] | undefined, LibraryState] =>
      current.entries === before ? [entries, publish(current, entries)] : [undefined, current]);
  })).pipe(Effect.withSpan('DeviceLibrary.reload'));

  const restore = command('恢复失败', before => Effect.gen(function*() {
    const restored = yield* restoreBuiltins;
    yield* SubscriptionRef.update(state, current => {
      // Restore adds built-ins. Preserve any custom save acknowledged after
      // the request started, even if the response is an older full catalog.
      if (current.entries === before) return publish(current, restored);
      const latest = new Map(restored.map(item => [item.definition.name, item]));
      for (const item of current.entries!) if (!before.includes(item)) latest.set(item.definition.name, item);
      return publish(current, [...latest.values()]);
    });
  })).pipe(Effect.withSpan('DeviceLibrary.restore'));

  const catalog = yield* CatalogUpdates;
  const changes = SubscriptionRef.changes(state);
  const updatedEntries = changes.pipe(
    Stream.map(value => value.entries),
    Stream.filter((entries): entries is DeviceModelEntry[] => !!entries),
    Stream.changesWith((before, after) => before === after),
  );
  yield* Effect.forkScoped(Stream.runForEach(updatedEntries, entries => catalog.publish({
    type:'models', models:entries.map(({definition, read_only}) => ({...definition, read_only})),
  })), {startImmediately:true});
  yield* refresh();
  return {snapshot, changes, refresh, create, inspect, remove, saved, reload, restore};
});

export class DeviceLibrarySession extends Context.Service<DeviceLibrarySession, Effect.Success<typeof make>>()('arena/DeviceLibrary') {}
export const deviceLibraryLayer = Layer.effect(DeviceLibrarySession, make);
