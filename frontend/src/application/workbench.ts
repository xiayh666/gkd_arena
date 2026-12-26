import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import type {DeviceModel, Status} from '../api';
import type {WorkspaceTransport} from '../core/http';
import {subscribe} from '../core/lifetime';
import {poll} from '../core/tasks';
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
  const state = yield* SubscriptionRef.make<Snapshot>(initialSnapshot);
  const current = () => SubscriptionRef.getUnsafe(state);
  const patch = (values: Partial<Snapshot>) => SubscriptionRef.update(state, before => ({...before, ...values}));
  const readDirectory = yield* FiberHandle.makeRuntime<WorkspaceTransport>();
  const readStatus = yield* FiberHandle.makeRuntime<WorkspaceTransport>();
  const runCommand = yield* FiberHandle.makeRuntime<WorkspaceTransport, never, boolean>();
  const hosted = host.mode === 'hosted';

  const syncDirectory = (checking?: Fiber.Fiber<void>) => Effect.matchEffect(directory, {
    onSuccess: value => Effect.as(patch({
      directory: value, directoryError: undefined, ...(hosted && {connection: 'online' as const}),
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
    retry: Effect.andThen(patch({directoryError: undefined}), Effect.sync(reload)),
    replaceModels: (device_models: DeviceModel[]) => SubscriptionRef.update(state, value => {
      const dir = value.directory;
      return dir ? {...value, directory: {...dir, catalog: {...dir.catalog, device_models}}} : value;
    }),
    operate,
  };
});

export class Workbench extends Context.Service<Workbench, Effect.Success<typeof makeWorkbench>>()('arena/Workbench') {}
export const workbenchLayer = Layer.effect(Workbench, makeWorkbench);
