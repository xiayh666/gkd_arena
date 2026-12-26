import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {contract, InvalidResponse, list} from '../core/contract';
import {attempt, fromPromise, withDeadline} from '../core/tasks';
import {member, sessionResponse, type Access, type Member, type Session} from './identity';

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
    const payload = method ? yield* attempt(() => JSON.stringify(body ?? {})) : undefined;
    const {response, data} = yield* fromPromise(async signal => {
      const response = await fetch('/api/account/' + path, {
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
      if (response.status === 401 && path !== 'login') window.dispatchEvent(new Event('arena-session-refresh'));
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
  admit: (session?: Session) => Promise<void>,
) {
  const result = yield* accountTask(register ? 'register' : 'login', {
    method: 'POST', body: {username: username.trim(), password},
  });
  // Older gateways return 204. The controller then reads the fresh session.
  const session = result === undefined ? undefined : yield* sessionResponse(result);
  yield* Effect.uninterruptible(fromPromise(async () => {
    await admit(session);
    announceSessionChange();
  }));
});

export const changePassword = (current: string, password: string) =>
  Effect.asVoid(accountTask('password', {method:'POST', body:{current, password}}));

const page = S.Struct({
  users: list(member), pageSize: S.Int.check(S.isGreaterThan(0)),
  counts: S.Struct({all: S.Int, pending: S.Int, active: S.Int, disabled: S.Int}),
});
const events = S.Struct({events: list(S.Struct({
  actor: S.String, created: S.Int, previous: S.String, current: S.String,
}))});
export type Filter = keyof typeof page.Type.counts;

export function members(term: string, filter: Filter, pageNumber: number) {
  const params = new URLSearchParams({q: term.trim(), filter, page: String(pageNumber)});
  return accountTask('members?' + params).pipe(
    Effect.flatMap(contract(page, '成员列表响应无效')),
    Effect.map(data => ({...data, pages: Math.max(1, Math.ceil(data.counts[filter] / data.pageSize))})),
    Effect.delay(term ? 240 : 0),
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

// A tab that has already refreshed after login must not start the same
// session request again when its own broadcast is delivered.
export const tabId = Math.random().toString(36).slice(2);
export function announceSessionChange() {
  try {
    const channel = new BroadcastChannel('arena-account');
    channel.postMessage({ type: 'refresh', source: tabId });
    channel.close();
  } catch {
    /* The focus and visibility listeners also resync the session. */
  }
}
