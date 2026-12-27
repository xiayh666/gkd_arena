import * as Effect from 'effect/Effect';
import type {PreparedRequest} from '../core/http';
import {attempt, fromPromise, run} from '../core/tasks';
import {isSimulationPath} from '../desktop/paths';
import { isClosed, isOpen, SiteConnection, type Link, type OrderedChannel } from './siteChannel';
import { hosted, ConnectionLost, opened } from './peer';
import {ResourceLink, type Connection} from './connection';

type Receiver = {
  status?: number;
  chunks: Uint8Array<ArrayBuffer>[];
  size: number;
  resolve: (response: Response) => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
};
const maxDocument = 2 * 1024 * 1024;
const maxResult = 16 * 1024 * 1024;
const headerBytes = 7;

// Multiplex the existing JSON API over one ordered DataChannel. Resource
// transfers run on separate channels. Never replay a command after a disconnect.
class WorkspaceChannel {
  readonly ready: Promise<void>;
  private readonly channel: OrderedChannel;
  private readonly active = new Map<number, Receiver>();
  private next = 0;
  private disposed = false;
  private readonly opening = new AbortController();
  constructor(readonly pc: Link, private readonly link: Connection) {
    const dc = pc.createDataChannel('arena-api', { ordered: true });
    this.channel = dc;
    dc.binaryType = 'arraybuffer';
    this.ready = opened(dc, AbortSignal.any([this.opening.signal, AbortSignal.timeout(12000)])).then(
      () => {
        if (this.disposed) throw new ConnectionLost();
        link.online(pc);
        dc.onclose = dc.onerror = () => this.close();
        dc.onmessage = ({ data }) => this.accept(data);
      },
      () => {
        this.close();
        throw new ConnectionLost();
      },
    );
  }
  get closed() {
    return this.disposed || isClosed(this.channel);
  }
  close(lost = true) {
    if (this.disposed) return;
    this.disposed = true;
    this.opening.abort();
    for (const item of this.active.values()) {
      item.cleanup();
      item.reject(new ConnectionLost());
    }
    this.active.clear();
    this.channel.onclose = this.channel.onmessage = this.channel.onerror = null;
    this.channel.close();
    if (lost) this.link.lost(this.pc);
  }
  private accept(data: unknown) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < headerBytes) return this.close();
    const view = new DataView(data);
    const id = view.getUint32(0);
    const item = this.active.get(id);
    if (!item) return; // The caller may have canceled an in-flight read.
    const status = view.getUint16(4);
    const final = view.getUint8(6);
    item.size += data.byteLength - headerBytes;
    if (
      item.size > maxResult ||
      status < 200 ||
      status > 599 ||
      final > 1 ||
      (item.status !== undefined && item.status !== status)
    )
      return this.close();
    item.status = status;
    item.chunks.push(new Uint8Array(data, headerBytes));
    if (!final) return;
    this.active.delete(id);
    item.cleanup();
    if (status === 401 || status === 403) window.dispatchEvent(new Event('arena-session-refresh'));
    const noBody = status === 204 || status === 205 || status === 304;
    const body = noBody
      ? null
      : item.size === 0
        ? '{}'
        : item.chunks.length === 1
          ? item.chunks[0]
          : new Blob(item.chunks);
    item.resolve(new Response(body, { status, headers: { 'Content-Type': 'application/json' } }));
  }
  send(path: string, method: string, body: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
    signal.throwIfAborted();
    const dc = this.channel;
    if (this.disposed || !isOpen(dc)) throw new ConnectionLost();
    if (this.active.size >= 12 || dc.bufferedAmount > 512 * 1024) throw Error('工作空间繁忙，请稍后重试');
    const id = ++this.next;
    return new Promise<Response>((resolve, reject) => {
      const abort = () => {
        this.active.delete(id);
        reject(signal.reason);
        try {
          dc.send(JSON.stringify({ cancel: id }));
        } catch {
          this.close();
        }
      };
      this.active.set(id, {
        chunks: [],
        size: 0,
        resolve,
        reject,
        cleanup: () => signal.removeEventListener('abort', abort),
      });
      signal.addEventListener('abort', abort, { once: true });
      try {
        dc.send(JSON.stringify({ id, path, method, length: body.length }));
        for (let i = 0; i < body.length; i += 16384) dc.send(body.subarray(i, i + 16384));
      } catch {
        this.close();
      }
    });
  }
}

// The API channel belongs to the authorized workspace. Disposing it
// interrupts pending reads and writes without failing the shared file link.
class WorkspaceClient {
  private channel?: WorkspaceChannel;
  private readonly lifetime = new AbortController();
  constructor(private readonly link: Connection) {}

  close() {
    // Remove request listeners before interrupting the callers. A closing
    // socket cannot deliver cancel frames and must not fail the account link.
    this.channel?.close(false);
    this.lifetime.abort();
    this.channel = undefined;
  }

  private requestSignal(options: RequestInit) {
    const signal = options.signal
      ? AbortSignal.any([options.signal, this.lifetime.signal]) : this.lifetime.signal;
    signal.throwIfAborted();
    return signal;
  }

  send = async (path: string, options: RequestInit = {}): Promise<Response> => {
    if (!this.prepare) {
      const signal = this.requestSignal(options);
      const host = typeof location === 'undefined' ? 'localhost' : location.hostname;
      const statusRead = path === '/api/v1/status' && (options.method ?? 'GET') === 'GET';
      if (!statusRead && !['localhost','127.0.0.1','[::1]'].includes(host) && isSimulationPath(path.slice('/api/v1/'.length)))
        throw Error('请通过本机 Arena 地址或正式站点打开项目。');
      return fetch(path, {...options, signal});
    }
    const submit = await this.prepare(path, options);
    return submit(options.signal ?? AbortSignal.timeout(20_000));
  };

  prepare = !hosted ? undefined : async (path: string, options: RequestInit): Promise<PreparedRequest> => {
    const link = this.link;
    const signal = this.requestSignal(options);
    if (
      !path.startsWith('/api/v1/') ||
      path.length > 4096 ||
      (options.body != null && typeof options.body !== 'string')
    )
      throw Error('工作空间请求格式无效');
    const method = options.method ?? 'GET';
    const data = new TextEncoder().encode(options.body ?? '');
    if (data.length > maxDocument) throw Error('工作空间文档不可超过 2 MB');
    // Local control is never forwarded to the appliance, including on failure.
    const apiPath = path.slice('/api/v1/'.length);
    if (isSimulationPath(apiPath)) throw Error('当前场景没有绑定浏览器仿真。');
    const open = (pc: Link) => Effect.gen({self:this}, function*() {
      if (!this.channel || this.channel.pc !== pc || this.channel.closed) {
        this.channel?.close(false);
        this.channel = yield* attempt(() => new WorkspaceChannel(pc, link));
      }
      const channel = this.channel;
      yield* fromPromise(() => channel.ready);
      return channel;
    });
    // Preparation and submission share the same single GET recovery. A write
    // may never be replayed, even if the channel closes before its response.
    let retried = false;
    const recover = (pc: Link, error: Error) => {
      if (retried || !(error instanceof ConnectionLost) || method !== 'GET' ||
          (pc.connectionState === 'connected' && !link.viaSite())) return Effect.fail(error);
      retried = true;
      return Effect.flatMap(link.connect, next => next === pc ? Effect.fail(error) : open(next));
    };
    const channel = await run(Effect.flatMap(link.connect, pc =>
      Effect.catch(open(pc), error => recover(pc, error))), signal);
    const send = (channel: WorkspaceChannel) => {
      const pc = channel.pc;
      const request = fromPromise(signal => channel.send(path, method, data, signal));
      if (method === 'GET' || !(pc instanceof SiteConnection)) return request;
      return Effect.acquireUseRelease(
        Effect.sync(() => pc.hold()), () => request, release => Effect.sync(release),
      );
    };
    return requestSignal => run(Effect.catch(send(channel), error =>
      Effect.flatMap(recover(channel.pc, error), send)), AbortSignal.any([requestSignal, this.lifetime.signal]));
  };
}

export const openWorkspaceTransport = Effect.acquireRelease(
  Effect.map(ResourceLink, link => new WorkspaceClient(link)),
  client => Effect.sync(() => client.close()),
);
