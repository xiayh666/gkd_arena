import * as Effect from 'effect/Effect';
import {attempt, fromPromise, run, withDeadline} from '../core/tasks';
import { createContext, useContext } from 'react';

export const accessLabels = {
  pending: '待授权',
  view: '浏览资源',
  download: '下载资源',
  workspace: '使用工作空间',
} as const;
export type Access = keyof typeof accessLabels;
export const accessDetails: Record<Access, string> = {
  pending: '可以登录及修改密码，等待管理员授权。',
  view: '浏览资源包、缩略图和文件信息。',
  download: '包含浏览权限，可下载文件、整包 ZIP 和本机模型。',
  workspace: '包含下载权限，可编辑共享项目、机器人与设备，启动和控制仿真。',
};

export type Member = {
  id: number;
  username: string;
  owner: boolean;
  access: Access;
  disabled: boolean;
  created: number;
  lastLogin: number;
  revision: number;
};
export type Session = {
  user: Member | null;
  pending?: number;
  peer?: import('../downloads/peer').PeerConfig;
};
// Only use state embedded in this uncached document. Never restore login
// or permissions from a previous page or from client storage.
export function pageSession(): Session | undefined {
  const tag = document.querySelector('script#arena-session[type="application/json"]');
  const raw = tag?.textContent;
  tag?.remove();
  if (!raw) return;
  try {
    const value = JSON.parse(raw);
    if (value?.user === null || (value?.user?.id > 0 && Object.hasOwn(accessLabels, value.user.access)))
      return value;
  } catch {
    // An earlier server or missing placeholder can still use /session.
  }
}
export type Account = {
  user: Member;
  pending: number;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
};
export const AccountContext = createContext<Account | null>(null);
export const useAccount = () => useContext(AccountContext);
export const canDownload = (user: Member) => user.access === 'download' || user.access === 'workspace';
export const accountLabel = (user: Member) =>
  user.owner ? '管理员' : user.disabled ? '已停用' : accessLabels[user.access];
export const validName = /^[a-zA-Z0-9\p{Script=Han}][a-zA-Z0-9\p{Script=Han}_.-]{1,31}$/u;
export const passwordHint = '8 至 128 个字符，需含英文字母和数字，不能有空格';
export function passwordIssue(value: string) {
  const count = Array.from(value).length;
  if (count < 8 || count > 128) return '密码长度需为 8 至 128 个字符';
  if (/[\p{White_Space}\uFEFF]/u.test(value)) return '密码不能包含空格或其他空白字符';
  if (!/[a-z]/i.test(value) || !/[0-9]/.test(value)) return '密码需同时包含英文字母和数字';
  return '';
}

export class AccountError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
interface AccountOptions {
  method?: 'POST' | 'PATCH';
  body?: unknown;
}

export function accountTask<T = void>(path: string, {method, body}: AccountOptions = {}) {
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
      const data = response.status === 204 ? undefined
        : response.ok ? await response.json() : await response.json().catch(() => null);
      return {response, data};
    });
    if (!response.ok) {
      if (response.status === 401 && path !== 'login') window.dispatchEvent(new Event('arena-session-refresh'));
      return yield* Effect.fail(new AccountError(
        response.status,
        data?.message || (response.status === 429 ? '请求过于频繁，请稍后再试' : '账号服务暂时不可用，请重试'),
      ));
    }
    return data as T;
  });
  return withDeadline(task, path === 'session' ? 8000 : 20000);
}

export function accountRequest<T = void>(path: string, options: AccountOptions & {signal?: AbortSignal} = {}) {
  return run(accountTask<T>(path, options), options.signal);
}

export const messageFor = (error: unknown) =>
  error instanceof AccountError ? error.message : '连接失败，请检查网络后重试';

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
