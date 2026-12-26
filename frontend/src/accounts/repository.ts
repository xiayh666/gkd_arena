import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {contract, InvalidResponse, list} from '../core/contract';
import {attempt, fromPromise, withDeadline} from '../core/tasks';
import {AccountGateway} from './gateway';
import {member, sessionResponse, type Access, type Member} from './identity';

export class AccountError extends Data.TaggedError('AccountError')<{
  readonly status: number;
  readonly message: string;
}> {}

interface AccountOptions {
  method?: 'POST' | 'PATCH';
  body?: unknown;
}

export function accountTask(path: string, {method, body}: AccountOptions = {}) {
  const task = Effect.gen(function*() {
    const gateway = yield* AccountGateway;
    const payload = method ? yield* attempt(() => JSON.stringify(body ?? {})) : undefined;
    const {response, data} = yield* fromPromise(async signal => {
      const response = await gateway.send('/api/account/' + path, {
        method: method ?? 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: method ? {
          'Content-Type': 'application/json',
          'X-Arena-Account': '1',
          ...((path === 'login' || path === 'register') && {Prefer: 'return=representation'}),
        } : undefined,
        body: payload,
        signal,
      });
      const data: unknown = response.status === 204 ? undefined
        : response.ok ? await response.json() : await response.json().catch(() => null);
      return {response, data};
    });
    if (!response.ok) {
      if (response.status === 401 && path !== 'login') gateway.invalidate();
      const fallback = response.status === 429 ? '请求过于频繁，请稍后再试' : '账号服务暂时不可用，请重试';
      return yield* Effect.fail(new AccountError({
        status: response.status,
        message: S.is(S.Struct({message: S.NonEmptyString}))(data) ? data.message : fallback,
      }));
    }
    return data;
  });
  return withDeadline(task, path === 'session' ? 8000 : 20000);
}

export const messageFor = (error: unknown) =>
  error instanceof AccountError || error instanceof InvalidResponse ? error.message : '连接失败，请检查网络后重试';

export const readSession = Effect.flatMap(accountTask('session'), sessionResponse);
export const logout = Effect.asVoid(accountTask('logout', {method:'POST'}));

export const authenticate = Effect.fn('Accounts.authenticate')(function*(
  register: boolean, username: string, password: string,
) {
  const result = yield* accountTask(register ? 'register' : 'login', {
    method: 'POST', body: {username: username.trim(), password},
  });
  // Older gateways return 204. The controller then reads the fresh session.
  if (result === undefined) return undefined;
  const session = yield* sessionResponse(result);
  if (!session.user) return yield* Effect.fail(new InvalidResponse({message:'登录状态响应无效'}));
  return session;
});

export const updatePassword = (current: string, password: string) =>
  Effect.asVoid(accountTask('password', {method:'POST', body:{current, password}}));

const count = S.Int.check(S.isGreaterThanOrEqualTo(0));
const page = S.Struct({
  users: list(member), pageSize: S.Int.check(S.isGreaterThan(0)),
  counts: S.Struct({all: count, pending: count, active: count, disabled: count}),
});
const events = S.Struct({events: list(S.Struct({
  actor: S.String, created: S.Int, previous: S.String, current: S.String,
}))});
export type Filter = keyof typeof page.Type.counts;

export function members(term: string, filter: Filter, pageNumber: number) {
  const params = new URLSearchParams({q: term.trim(), filter, page: String(pageNumber)});
  return accountTask('members?' + params).pipe(
    Effect.flatMap(contract(page, '成员列表响应无效')),
    Effect.filterOrFail(({users, pageSize, counts}) =>
      counts.all === counts.active + counts.pending + counts.disabled &&
      users.length === Math.max(0, Math.min(pageSize, counts[filter] - (pageNumber - 1) * pageSize)) &&
      new Set(users.map(user => user.id)).size === users.length,
    () => new InvalidResponse({message:'成员列表与分页统计不一致'})),
    Effect.map(data => ({...data, pages: Math.max(1, Math.ceil(data.counts[filter] / data.pageSize))})),
  );
}

export const historyOf = (id: number) => accountTask('members/' + id + '/events').pipe(
  Effect.flatMap(contract(events, '授权记录响应无效')),
  Effect.map(data => data.events),
);

export function editMember(subject: Member, access: Access, disabled: boolean) {
  if (subject.owner) return Effect.fail(new AccountError({status: 403, message:'不能修改管理员权限'}));
  return Effect.asVoid(accountTask('members/' + subject.id, {
    method: 'PATCH', body: {access, disabled, revision: subject.revision},
  }));
}
