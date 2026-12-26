import * as Effect from 'effect/Effect';
import {fromPromise, run as execute} from '../core/tasks';
import {waitForOperation} from '../application/operations';
import type {Catalog, Operation, SceneDocument, Status} from '../api';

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
export function isSimulationPath(path: string) {
  return /^(?:scene\/|status$|operations\/|projects\/[^/]+\/load$|(?:project|projects\/[^/]+)\/scenes\/[^/]+\/load$)/.test(path) ||
    (path.startsWith('robots/') && path.split('/').length >= 3 && !path.endsWith('/usage'));
}

async function localResponse(path: string, run?: string, options: RequestInit = {}) {
  const headers = new Headers();
  headers.set('X-Arena-Desktop', protocol);
  if (run) headers.set('X-Arena-Run', run);
  if (options.body != null) headers.set('Content-Type','application/json');
  try {
    return await fetch(endpoint + path, {
      method: options.method ?? 'GET', headers, body: options.body,
      signal: options.signal ?? AbortSignal.timeout(4000), keepalive: options.keepalive,
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', mode: 'cors',
    });
  } catch (error) {
    if (options.signal?.aborted && options.signal.reason?.name === 'AbortError') throw error;
    throw new DesktopOffline();
  }
}

async function json<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null);
  if (!response.ok) throw Error(data?.message || '本机仿真操作失败，请检查运行环境。');
  if (!data) throw new DesktopOffline();
  return data;
}

function local<T>(path: string, run?: string, options: RequestInit = {}, timeout = 4000) {
  const read = fromPromise(async signal => json<T>(await localResponse(path, run, {...options, signal})));
  return Effect.timeoutOrElse(read, {duration: timeout, orElse: () => Effect.fail(new DesktopOffline())});
}

export const statusTask = Effect.flatMap(local<Snapshot>('status', undefined, {}, 2400), status => {
  const binding = status.binding;
  if (status.protocol !== protocol || !Array.isArray(status.scene?.robots) ||
      (binding !== null && (!binding?.run || !binding.project || !binding.key || !binding.revision)))
    return Effect.fail(new DesktopOffline());
  return Effect.succeed(status);
});

export const desktopStatus = () => execute(statusTask);
export const desktopCatalog = (run: string) => local<Catalog>('catalog', run);
export const startTask = (project: string, doc: SceneDocument) =>
  local<Operation>('scene/start', undefined, {
    method: 'POST', body: JSON.stringify({project, key: doc.key, revision: doc.revision, document: doc.document}),
  }, 30000);
export const stopTask = (run: string) => local<Operation>('scene/stop', run, {method:'POST'});
export const startDesktop = (project: string, doc: SceneDocument) => execute(startTask(project, doc));
export const stopDesktop = (run: string) => execute(stopTask(run));
export function desktopProgram(run: string, path: string) {
  if (!control.test(path) || !path.includes('/programs/')) return Effect.fail(Error('无效的程序操作'));
  return local<Operation>(path, run, {method:'POST'});
}
export function waitForDesktop(run: string, op: Operation) {
  return waitForOperation(op, id => local<Operation>(
    'operations/' + encodeURIComponent(id), run, {}, 4500,
  ), 350);
}

// A single editor is mounted per tab. Its bound run is revoked immediately
// on unmount, disconnection, scene switch or a dirty scene.
let selectedRun: string | undefined;
export function bindDesktop(run?: string) {
  selectedRun = run;
  return () => { if (selectedRun === run) selectedRun = undefined; };
}
export async function desktopControl(path: string, options: RequestInit) {
  const run = selectedRun;
  if (!run || !control.test(path)) throw Error('当前场景没有绑定本机仿真。');
  const response = await localResponse(path, run, options);
  if (run !== selectedRun) throw Error('本机仿真已切换。');
  return response;
}
