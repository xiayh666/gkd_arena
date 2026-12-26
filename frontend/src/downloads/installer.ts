import * as Effect from 'effect/Effect';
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

function request(init: RequestInit) {
  return withDeadline(fromPromise(async signal => {
    if (!localInstaller(location.hostname)) throw Error('仅支持在本机管理仿真服务资源。');
    const reply = await fetch('/api/v1/resources', {...init, signal});
    const data: unknown = await reply.json().catch(() => undefined);
    if (!reply.ok) throw Error(failure(data) ? data.error : '资源服务不可用');
    return data;
  }), 15_000);
}

export const watchInstallation = Effect.fn('Installer.watch')(function*(publish: (value: Catalog) => void) {
  const read = request({cache:'no-store'}).pipe(
    Effect.flatMap(status),
    Effect.tap(data => Effect.sync(() => publish(data))),
  );
  yield* Effect.repeat(read, {schedule: Schedule.spaced(900), while: data => data.packages.some(busy)});
});

export const install = Effect.fn('Installer.enqueue')(function*(ids: string[]) {
  if (!ids.length) return yield* Effect.fail(Error('请选择要安装的资源包。'));
  const data = yield* request({
    method:'POST', headers:{'Content-Type':'application/json', 'X-Arena-Action':'install'},
    body:JSON.stringify(ids),
  });
  yield* receipt(data);
});
