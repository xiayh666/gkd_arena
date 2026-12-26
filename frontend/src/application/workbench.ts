import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as Layer from 'effect/Layer';
import * as RcRef from 'effect/RcRef';
import type * as Scope from 'effect/Scope';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import type {DeviceModel, Status} from '../api';
import type {WorkspaceTransport} from '../core/http';
import {subscribe} from '../core/lifetime';
import {poll} from '../core/tasks';
import {CatalogUpdates, catalogUpdatesLayer} from './catalog';
import {directory, operation, runtimeStatus} from './operations';

type Link = {
  snapshot(): string;
  subscribe(changed: () => void): () => void;
};

export type Host = {
  notify(message: string, severity: 'warning' | 'error' | 'success'): void;
} & ({mode: 'hosted'; link: Link} | {mode: 'local'; hidden(): boolean});

export class WorkbenchHost extends Context.Service<WorkbenchHost, Host>()('arena/WorkbenchHost') {}

export interface Snapshot {
  readonly directory?: Effect.Success<typeof directory>;
  readonly directoryError?: string;
  readonly status?: Status;
  readonly connection: 'pending' | 'online' | 'offline';
  readonly linkDown: boolean;
  readonly command?: 'starting' | 'executing' | 'cancelling';
}

export const initialSnapshot: Snapshot = {connection: 'pending', linkDown: false};

const makeWorkbench = Effect.gen(function*() {
  const host = yield* WorkbenchHost;
  const catalog = yield* CatalogUpdates;
  const state = yield* SubscriptionRef.make<Snapshot>(initialSnapshot);
  const current = () => SubscriptionRef.getUnsafe(state);
  const patch = (values: Partial<Snapshot>) => SubscriptionRef.update(state, before => ({...before, ...values}));
  const readDirectory = yield* FiberHandle.makeRuntime<WorkspaceTransport>();
  const readStatus = yield* FiberHandle.makeRuntime<WorkspaceTransport>();
  const runCommand = yield* FiberHandle.makeRuntime<WorkspaceTransport, never, boolean>();
  const hosted = host.mode === 'hosted';

  // Keep a newer model receipt when a directory request that started earlier
  // completes. The next explicitly requested directory may replace it.
  let modelRevision = 0;
  let confirmedModels: DeviceModel[] | undefined;
  const modelChanges = new Map<string, DeviceModel>();
  function applyModels(models: DeviceModel[]) {
    return (confirmedModels ?? models).map(model => modelChanges.get(model.name) ?? model);
  }
  const syncDirectory = (checking?: Fiber.Fiber<void>) => Effect.suspend(() => {
    const before = modelRevision;
    confirmedModels = undefined;
    modelChanges.clear();
    return Effect.matchEffect(directory, {
      onSuccess: value => Effect.as(patch({
        directory: before !== modelRevision
          ? {...value, catalog:{...value.catalog, device_models:applyModels(value.catalog.device_models)}} : value,
        directoryError: undefined, ...(hosted && {connection: 'online' as const}),
      }), value.project),
      onFailure: ({message}) => Effect.gen(function*() {
        const previous = current();
        yield* patch({directoryError: message, ...(hosted && {connection: 'offline' as const})});
        // A local refresh checks the service and the directory concurrently.
        // If both fail the connection owns the error, independent of reply order.
        if (checking) yield* Fiber.await(checking);
        const disconnected = hosted ? host.link.snapshot() === 'failed' : current().connection === 'offline';
        if (!disconnected && previous.directoryError !== message)
          host.notify('内容目录加载失败：' + message, 'error');
        return undefined;
      }),
    });
  });
  const reload = () => { readDirectory(syncDirectory()); };
  const syncStatus = Effect.matchEffect(runtimeStatus, {
    onSuccess: status => Effect.gen(function*() {
      const previous = current().connection;
      yield* patch({status, connection: 'online'});
      if (previous === 'offline') host.notify('运行服务已重新连接', 'success');
    }),
    onFailure: () => Effect.gen(function*() {
      const previous = current().connection;
      yield* patch({connection: 'offline'});
      if (previous !== 'offline') host.notify('连接已中断，请检查运行服务。', 'warning');
    }),
  });
  const refreshStatus = (replace = false) => {
    if (!hosted) readStatus(syncStatus, {onlyIfMissing: !replace});
  };

  // The scope owns the link listener, the poller and all in-flight reads.
  // An online event only retries a failed directory read, never a command.
  if (hosted) {
    const linkChanged = yield* FiberHandle.makeRuntime<never>();
    const changed = () => {
      const link = host.link.snapshot();
      linkChanged(Effect.gen(function*() {
        yield* patch({linkDown: link === 'failed'});
        if (link === 'connected' && current().directoryError) reload();
      }));
    };
    yield* subscribe(() => host.link.subscribe(changed));
    changed();
  } else {
    yield* Effect.forkScoped(poll(Effect.sync(() => {
      const {connection, command} = current();
      if (!command && (connection === 'pending' || !host.hidden())) refreshStatus();
    }), 2000));
  }
  yield* catalog.listen(event => {
    if (event.type === 'robots') return Effect.sync(reload);
    return SubscriptionRef.update(state, value => {
      if (event.type === 'models') {
        confirmedModels = event.models;
        modelChanges.clear();
      } else modelChanges.set(event.model.name, event.model);
      modelRevision++;
      const dir = value.directory;
      if (!dir) return value;
      const device_models = applyModels(dir.catalog.device_models);
      return {...value, directory:{...dir, catalog:{...dir.catalog, device_models}}};
    });
  });
  reload();

  const operate = Effect.fn('Workbench.operate')(function*(path: string, label: string) {
    if (hosted) return false;
    // Reserve before invoking the transport. Only an explicit stop can
    // supersede the desktop's pending start, including during job polling.
    const accepted = yield* SubscriptionRef.modify(state, (before): [boolean, Snapshot] => {
      const cancelStart = before.command === 'starting' && path === 'scene/stop'
        && before.status?.capabilities?.includes('webots_physics') && before.status.scene.phase === 'starting';
      if (before.connection !== 'online' || (before.command && !cancelStart)) return [false, before];
      const command = cancelStart ? 'cancelling' : path === 'scene/start' ? 'starting' : 'executing';
      return [true, {...before, command}];
    });
    if (!accepted) return false;
    const progress = () => {
      if (path === 'scene/start' && current().status?.capabilities?.includes('webots_physics')) refreshStatus();
    };
    const job = operation(path, progress).pipe(
      Effect.match({
        onFailure: error => { host.notify(label + '：' + error.message, 'error'); return false; },
        onSuccess: () => { host.notify(label + '：完成', 'success'); return true; },
      }),
      Effect.tap(() => patch({command: undefined})),
      Effect.tap(() => Effect.sync(() => refreshStatus(true))),
    );
    const exit = yield* Fiber.await(runCommand(job));
    return exit._tag === 'Success' && exit.value;
  });

  return {
    changes: SubscriptionRef.changes(state),
    snapshot: SubscriptionRef.get(state),
    // Publish the same confirmed project to the editor. A superseded or
    // failed refresh must never hand a cached project to a waiting caller.
    refresh: Effect.gen(function*() {
      const checking = hosted ? undefined : readStatus(syncStatus);
      const result = yield* Fiber.await(readDirectory(syncDirectory(checking)));
      return result._tag === 'Success' ? result.value : undefined;
    }),
    invalidate: Effect.sync(() => { reload(); refreshStatus(true); }),
    retry: Effect.andThen(patch({directoryError: undefined}), Effect.sync(reload)),
    operate,
  };
});

export class Workbench extends Context.Service<Workbench, Effect.Success<typeof makeWorkbench>>()('arena/Workbench') {}
// A workbench is borrowed by the active page and its editors. There is one
// poller per workspace, with no reads before the first or after the last user.
export class WorkbenchAccess extends Context.Service<WorkbenchAccess, {
  readonly acquire: Effect.Effect<Workbench['Service'], never, Scope.Scope>;
}>()('arena/WorkbenchAccess') {}

export const workbenchAccessLayer = Layer.effect(WorkbenchAccess, Effect.gen(function*() {
  const shared = yield* RcRef.make({acquire:makeWorkbench});
  return {acquire:RcRef.get(shared)};
}));
export const sharedWorkbench = Layer.effect(Workbench, Effect.flatMap(WorkbenchAccess, access => access.acquire));
export const workbenchLayer = Layer.provide(Layer.provide(sharedWorkbench, workbenchAccessLayer), catalogUpdatesLayer);
