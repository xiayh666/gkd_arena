import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as Schedule from 'effect/Schedule';
import * as S from 'effect/Schema';
import {contract, list} from '../core/contract';
import {fromPromise, withDeadline} from '../core/tasks';

// This endpoint installs files on a local simulation host. It must never
// be routed through a hosted workspace or the account resource channel.
export const localInstaller = (hostname: string) =>
  import.meta.env.MODE !== 'site' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

const pack = S.Struct({
  id: S.NonEmptyString, name: S.String, category: S.String, version: S.String, requires: list(S.String),
  total: S.Int.check(S.isGreaterThan(0)), done: S.Int.check(S.isGreaterThanOrEqualTo(0)),
  state: S.Literals(['installed','missing','queued','downloading','failed','incomplete']),
  error: S.optional(S.NullOr(S.String)),
});
const catalog = S.Struct({
  required: S.optional(list(S.String)), configured: S.Boolean,
  packages: list(pack.check(S.makeFilter<typeof pack.Type>(p => p.done <= p.total))),
});
export type Catalog = typeof catalog.Type;
export const busy = (p: typeof pack.Type) => p.state === 'queued' || p.state === 'downloading';
export const needed = (p: typeof pack.Type) => p.state !== 'installed' && !busy(p);
const status = contract(catalog, '资源清单格式无效');
const receipt = contract(S.Struct({queued: S.Literal(true)}), '未确认安装请求，请刷新状态。');
const failure = S.is(S.Struct({error: S.NonEmptyString}));

export class InstallationTransport extends Context.Service<InstallationTransport, {
  readonly request: (init: RequestInit) => Effect.Effect<unknown, Error>;
}>()('arena/InstallationTransport') {}

function request(init: RequestInit) {
  return withDeadline(fromPromise(async signal => {
    if (!localInstaller(location.hostname)) throw Error('仅支持在本机管理仿真服务资源。');
    const reply = await fetch('/api/v1/resources', {...init, signal});
    const data: unknown = await reply.json().catch(() => undefined);
    if (!reply.ok) throw Error(failure(data) ? data.error : '资源服务不可用');
    return data;
  }), 15_000);
}

export const browserInstaller = Layer.succeed(InstallationTransport, {request});

const poll = Effect.fn('Installer.watch')(function*(publish: (value: Catalog) => Effect.Effect<void>) {
  const host = yield* InstallationTransport;
  const read = host.request({cache:'no-store'}).pipe(Effect.flatMap(status), Effect.tap(publish));
  yield* Effect.repeat(read, {schedule: Schedule.spaced(900), while: data => data.packages.some(busy)});
});

const enqueue = Effect.fn('Installer.enqueue')(function*(ids: string[]) {
  if (!ids.length) return yield* Effect.fail(Error('请选择要安装的资源包。'));
  const host = yield* InstallationTransport;
  const data = yield* host.request({
    method:'POST', headers:{'Content-Type':'application/json', 'X-Arena-Action':'install'},
    body:JSON.stringify(ids),
  });
  yield* receipt(data);
});

export interface Installation {
  readonly catalog?: Catalog;
  readonly busy: boolean;
  readonly error?: string;
}
export const initialInstallation: Installation = {busy:false};

const makeInstaller = Effect.gen(function*() {
  const state = yield* SubscriptionRef.make(initialInstallation);
  const read = yield* FiberHandle.makeRuntime<InstallationTransport, never, void>();
  const write = yield* FiberHandle.makeRuntime<InstallationTransport, never, void>();
  const patch = (change: Partial<Installation>) =>
    SubscriptionRef.update(state, previous => ({...previous, ...change}));
  const watch = Effect.catch(poll(catalog => patch({catalog, error:undefined})), () =>
    patch({error:'无法连接仿真主机的资源服务，请检查 resources 服务后刷新。'}));
  const refresh = Effect.sync(() => { read(watch); });
  const install = (ids: string[]) => Effect.gen(function*() {
    // Reserve before the POST. Polling and manual refresh can supersede GETs
    // but may never replay a write with an ambiguous result.
    const accepted = yield* SubscriptionRef.modify(state, (previous): [boolean, Installation] => {
      if (previous.busy || !previous.catalog?.configured) return [false, previous];
      return [true, {...previous, busy:true, error:undefined}];
    });
    if (!accepted) return;
    write(Effect.matchEffect(enqueue(ids), {
      onFailure: error => patch({busy:false, error:error.message}),
      onSuccess: () => Effect.andThen(patch({busy:false}), refresh),
    }));
  });
  yield* refresh;
  return {changes: SubscriptionRef.changes(state), snapshot: SubscriptionRef.get(state), refresh, install};
});

export class HostInstaller extends Context.Service<HostInstaller, Effect.Success<typeof makeInstaller>>()('arena/HostInstaller') {}
export const installerLayer = Layer.effect(HostInstaller, makeInstaller);

// Compatibility for standalone hosts without an application runtime.
export function watchInstallation(publish: (value: Catalog) => void) {
  return Effect.provideService(poll(value => Effect.sync(() => publish(value))), InstallationTransport, {request});
}
export function install(ids: string[]) {
  return Effect.provideService(enqueue(ids), InstallationTransport, {request});
}
