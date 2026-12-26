import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {catalogResponse, operationResponse, statusResponse} from '../application/contracts';
import {waitForOperation} from '../application/operations';
import {fromPromise} from '../core/tasks';
import type {Operation, SceneDocument, Status} from '../api';

const endpoint = 'http://127.0.0.1:17906/api/v1/';
const protocol = 'arena-desktop-v1';
export type Binding = {project: string; key: string; revision: string; run: string};
export type Snapshot = Status & {protocol: string; binding: Binding | null};

export class DesktopOffline extends Error {
  constructor() {
    super('未连接本机 Webots 服务。请在这台电脑上启动服务，并允许浏览器访问本地网络。');
  }
}

const control = /^robots\/[^/]+\/(?:can\/[0-9]+-[0-9]+-[0-9]+\/[0-9]+|arm-positions|electromagnets|navigation(?:\/mission)?|remotes\/[^/]+|programs\/[^/]+\/(?:start|restart|stop))$/;
export type DesktopSend = (url:string, options:RequestInit) => Promise<Response>;
const validBinding = S.is(S.Struct({
  protocol:S.Literal(protocol), binding:S.NullOr(S.Struct({
    project:S.NonEmptyString, key:S.NonEmptyString, revision:S.NonEmptyString, run:S.NonEmptyString,
  })),
}));

async function localResponse(send:DesktopSend, path: string, run?: string, options: RequestInit = {}) {
  const headers = new Headers();
  headers.set('X-Arena-Desktop', protocol);
  if (run) headers.set('X-Arena-Run', run);
  if (options.body != null) headers.set('Content-Type','application/json');
  try {
    return await send(endpoint + path, {
      method: options.method ?? 'GET', headers, body: options.body,
      signal: options.signal ?? AbortSignal.timeout(4000), keepalive: options.keepalive,
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', mode: 'cors',
    });
  } catch (error) {
    if (options.signal?.aborted && options.signal.reason?.name === 'AbortError') throw error;
    throw new DesktopOffline();
  }
}

async function json(response: Response): Promise<unknown> {
  const data = await response.json().catch(() => null);
  if (!response.ok) throw Error(typeof data?.message === 'string' ? data.message : '本机仿真操作失败，请检查运行环境。');
  if (!data) throw new DesktopOffline();
  return data;
}

// All commands stay on the injected loopback transport. Only reads of a
// previously accepted operation repeat. No workspace or hosted fallback.
export function desktopClient(send:DesktopSend) {
  const local = (path:string, run?:string, options:RequestInit = {}, timeout = 4000) =>
    fromPromise(async signal => json(await localResponse(send, path, run, {...options, signal}))).pipe(
      Effect.timeoutOrElse({duration:timeout, orElse:() => Effect.fail(new DesktopOffline())}),
    );
  const status = Effect.flatMap(local('status', undefined, {}, 2400), value => {
    if (!validBinding(value)) return Effect.fail(new DesktopOffline());
    return statusResponse(value).pipe(
      Effect.map((state): Snapshot => ({...state, protocol, binding:value.binding})),
      Effect.mapError(() => new DesktopOffline()),
    );
  });
  const catalog = (run:string) => Effect.flatMap(local('catalog', run), catalogResponse);
  const submit = (path:string, run?:string, body?:string) =>
    Effect.flatMap(local(path, run, {method:'POST', body}, path === 'scene/start' ? 30000 : 4000), operationResponse);
  const start = (project:string, doc:SceneDocument) => submit('scene/start', undefined,
    JSON.stringify({project, key:doc.key, revision:doc.revision, document:doc.document}));
  const stop = (run:string) => submit('scene/stop', run);
  const program = (run:string, path:string) => !control.test(path) || !path.includes('/programs/')
    ? Effect.fail(Error('无效的程序操作')) : submit(path, run);
  const wait = (run:string, op:Operation) => waitForOperation(op, id =>
    Effect.flatMap(local('operations/' + encodeURIComponent(id), run, {}, 4500), operationResponse), 350);

  // A capability belongs to one attachment. Even reselecting the same
  // run after editing cannot revive a retained callback or a late reply.
  const attach = (id:string) => {
    const scope = new AbortController();
    const revoked = () => Error('本机仿真已切换。');
    const request = (path:string, options:RequestInit) => fromPromise(async signal => {
      if (scope.signal.aborted) throw revoked();
      if (!control.test(path)) throw Error('当前场景没有绑定本机仿真。');
      const signals = [scope.signal, signal, options.signal ?? AbortSignal.timeout(4000)];
      try {
        const result = await localResponse(send, path, id, {...options, signal:AbortSignal.any(signals)});
        if (scope.signal.aborted) throw revoked();
        return result;
      } catch (error) {
        if (scope.signal.aborted) throw revoked();
        throw error;
      }
    });
    return {request, close:() => scope.abort()};
  };
  return {status, catalog, start, stop, program, wait, attach};
}
