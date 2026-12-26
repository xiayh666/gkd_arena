import * as Deferred from 'effect/Deferred';
import {listen} from '../core/lifetime';
import {isAnswer, isHeader, isTrailer, parseControl, ProtocolError, responseError, ServiceError} from './protocol';
import * as Effect from 'effect/Effect';
import {attempt, fromPromise, run, withDeadline} from '../core/tasks';
import { isClosed, isOpen, SiteConnection, type Link, type OrderedChannel } from './siteChannel';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

export const hosted = import.meta.env.MODE === 'site';
export type PeerConfig = { stun: string; previews: string; index?: string; fallback?: 'wss' };
export const offlineMessage = '暂时无法连接一体机，请检查网络后重试。';
export type PeerState = 'idle' | 'connecting' | 'connected' | 'failed';
export class ConnectionLost extends Error {
  constructor(message = offlineMessage) { super(message); }
}
export type TransferOptions = {
  restart?: () => void;
  signal?: AbortSignal;
  expected?: number;
  hash?: string;
  progress?: (done: number) => void;
  upload?: File;
  simulation?: { density: number; seed: number };
  offset?: number;
  limit?: number;
};
function checkCode(code: number) {
  if (code === 401 || code === 403) window.dispatchEvent(new Event('arena-session-refresh'));
  return responseError(code);
}

// Only transport failures are candidates for a site-channel fallback.
const terminal = (error: unknown) => error instanceof ProtocolError ||
  (error instanceof ServiceError && (error.code === 401 || error.code === 403));

// Stop gathering as soon as a public route has been discovered. The
// browser itself initiates LAN checks, without giving its LAN IP to HTTPS.
function waitForIce(pc: RTCPeerConnection) {
  return Effect.timeoutOrElse(Effect.scoped(Effect.gen(function*() {
    const ready = yield* Deferred.make<void>();
    const complete = () => { Deferred.doneUnsafe(ready, Effect.void); };
    const changed = () => { if (pc.iceGatheringState === 'complete') complete(); };
    yield* listen(pc, 'icegatheringstatechange', changed);
    yield* listen(pc, 'icecandidate', event => {
      const {candidate} = event as RTCPeerConnectionIceEvent;
      if (!candidate || candidate.type === 'srflx') complete();
    });
    changed();
    yield* Deferred.await(ready);
  })), {duration: 1600, orElse: () => Effect.void});
}

function channelReady(dc: OrderedChannel): Effect.Effect<void, ConnectionLost> {
  return Effect.suspend(() => {
    if (isOpen(dc)) return Effect.void;
    if (isClosed(dc)) return Effect.fail(new ConnectionLost());
    return Effect.callback<void, ConnectionLost>(resume => {
      dc.onopen = () => resume(Effect.void);
      dc.onerror = dc.onclose = () => resume(Effect.fail(new ConnectionLost()));
    }).pipe(Effect.ensuring(Effect.sync(() => { dc.onopen = dc.onerror = dc.onclose = null; })));
  });
}

export function opened(dc: OrderedChannel, signal: AbortSignal) {
  return run(channelReady(dc), signal);
}

export class ResourcePeer {
  private pc?: RTCPeerConnection;
  private pending?: Promise<Link>;
  private site?: SiteConnection;
  private probing?: SiteConnection;
  private transfers = new AbortController();
  private disposed = false;
  private generation = 0;
  viaSite = () => this.site !== undefined;
  private controller?: AbortController;
  private config?: PeerConfig;
  private state: PeerState = 'idle';
  private answered = false;
  private overlay = false;
  viaTailscale = () => this.overlay;
  private identity?: number;
  get accountId() { return this.identity; }
  private readonly listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    if (this.disposed) return () => {};
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  snapshot = () => this.state;
  // The launch meter advances only after the answer has been accepted and
  // then after the browser has actually opened the ordered data channel.
  openingStep() { return this.state === 'connected' ? 5 : this.answered ? 4 : 3; }
  private set(state: PeerState) {
    if (this.state !== state) {
      if (state === 'connecting' || state === 'idle') this.answered = false;
      if (state !== 'connected') this.overlay = false;
      this.state = state;
      this.listeners.forEach((fn) => fn());
    }
  }
  configure(user: number, config?: PeerConfig) {
    if (this.disposed) return;
    if (this.identity !== user || this.config?.stun !== config?.stun || this.config?.fallback !== config?.fallback) this.close();
    this.identity = user;
    this.config = config;
  }
  // A pagehide or password change closes the current connection only.
  // Releasing the account scope also revokes retained callbacks and identity.
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.identity = undefined;
    this.config = undefined;
    this.listeners.clear();
    this.close();
  }
  close() {
    this.generation++;
    const pc = this.pc, site = this.site, transfers = this.transfers;
    this.transfers = new AbortController();
    this.probing = undefined;
    this.site = undefined;
    this.pc = undefined;
    this.pending = undefined;
    this.controller?.abort();
    this.controller = undefined;
    transfers.abort();
    if (pc) {
      pc.onconnectionstatechange = null;
      pc.close();
    }
    site?.close();
    this.set('idle');
  }
  private async establish() {
    if (typeof RTCPeerConnection === 'undefined' || !this.config) throw Error(offlineMessage);
    const { stun } = this.config;
    // No TURN service or replacement download URL is accepted.
    const servers = stun && /^stun:[a-zA-Z0-9.-]+:[0-9]+$/.test(stun) ? [{ urls: stun }] : [];
    const pc = new RTCPeerConnection({ iceServers: servers });
    this.pc = pc;
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) {
        this.pc = undefined;
        if (this.probing && this.site) {
          pc.close();
          return;
        }
        if (!this.pending && this.config?.fallback === 'wss') this.fallback();
        else if (!this.pending) this.set(pc.connectionState === 'closed' ? 'idle' : 'failed');
        pc.close();
      }
    };
    const controller = this.controller = new AbortController();
    const deadline = this.config.fallback === 'wss' ? 4500 : 20000;
    let ready: RTCDataChannel;
    try {
      ready = pc.createDataChannel('arena-ready');
    } catch (error) {
      this.pc = undefined;
      this.controller = undefined;
      pc.onconnectionstatechange = null;
      pc.close();
      throw error;
    }
    // The appliance checks the actual selected local ICE endpoint. A hint
    // is optional and never delays startup on a LAN or an older appliance.
    ready.onmessage = (event) => {
      if (this.pc === pc && event.data === 'tailscale') {
        this.overlay = true;
        this.listeners.forEach((fn) => fn());
      }
    };
    const owner = this;
    const negotiate = Effect.gen(function*() {
      const offer = yield* fromPromise(() => pc.createOffer());
      yield* fromPromise(() => pc.setLocalDescription(offer));
      yield* waitForIce(pc);
      if (owner.pc !== pc) return yield* Effect.fail(Error(offlineMessage));
      // Host candidates can initiate the direct connection themselves. Their
      // private addresses stay in the browser, outside the signaling exchange.
      const sdp = pc
        .localDescription!.sdp.split('\r\n')
        .filter((line) => !line.startsWith('a=candidate:') || line.includes(' typ srflx '))
        .map((line) =>
          line.startsWith('a=candidate:')
            ? line.replace(/ raddr [^ ]+ rport \d+/, ' raddr 0.0.0.0 rport 0')
            : line,
        )
        .join('\r\n');
      const answer = yield* fromPromise(async signal => {
        const response = await fetch('/api/account/peer', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
          headers: {'X-Arena-Account': '1', 'Content-Type': 'application/json'},
          body: JSON.stringify({sdp}),
        });
        signal.throwIfAborted();
        if (!response.ok) throw checkCode(response.status);
        return parseControl(await response.text());
      });
      if (!isAnswer(answer) || / typ relay\b/.test(answer.sdp))
        return yield* Effect.fail(new ProtocolError({reason:'negotiation', message:offlineMessage}));
      yield* fromPromise(() => pc.setRemoteDescription(answer));
      if (owner.pc !== pc) return yield* Effect.fail(Error(offlineMessage));
      owner.answered = true;
      owner.listeners.forEach(fn => fn());
      yield* channelReady(ready);
      if (owner.pc !== pc) return yield* Effect.fail(Error(offlineMessage));
      yield* attempt(() => ready.send('ok'));
      owner.controller = undefined;
      owner.set('connected');
      return pc;
    });
    try {
      return await run(withDeadline(negotiate, deadline), controller.signal);
    } catch (e) {
      if (this.pc === pc) {
        this.pc = undefined;
        pc.onconnectionstatechange = null;
        pc.close();
      }
      if (terminal(e) || e instanceof ServiceError || (e instanceof Error && e.name === 'Error')) throw e;
      throw Error(offlineMessage);
    } finally {
      // The appliance closes this channel after receiving 'ok'. Allow
      // the route hint in flight to reach the browser first.
      if (this.controller === controller) this.controller = undefined;
      if (this.pc !== pc) {
        ready.onmessage = null;
        pc.onconnectionstatechange = null;
        ready.close();
      }
    }
  }
  // A site link is selected only for a connection failure. Authorization,
  // validation and checksum failures always stay errors on the original link.
  async retryDirect() {
    const site=this.site;
    if (!site) return this.connect();
    if (this.probing) return site;
    const busyMessage='下载、写入或遥控进行中，完成后可重试直连。';
    if (site.busy) throw Error(busyMessage);
    this.probing = site;
    try {
      // Leave the working site channel in place while ICE is negotiating.
      const pc=await this.establish();
      if (site!==this.site || this.pc!==pc || site.busy) {
        if (this.pc===pc) this.pc=undefined;
        pc.close();
        if (site === this.site) this.overlay = false;
        if (site.busy) throw Error(busyMessage);
        throw new ConnectionLost();
      }
      this.site=undefined;
      site.close();
      this.listeners.forEach(fn=>fn());
      return pc;
    } catch(error) {
      if(site!==this.site || terminal(error) || (error instanceof Error&&error.message===busyMessage))throw error;
      this.overlay=false;
      return site;
    } finally {
      if (this.probing === site) this.probing = undefined;
    }
  }

  private fallback() {
    this.site ??= new SiteConnection();
    this.pc = undefined;
    this.controller = undefined;
    this.set('connecting');
    this.answered = true;
    this.listeners.forEach((fn) => fn());
    return this.site;
  }

  online(link: Link) {
    if (link === this.site) this.set('connected');
  }

  lost(link: Link) {
    if (link === this.site) {
      // An interrupted file does not take down a healthy workspace.
      if (!this.site?.open) this.set('failed');
      return;
    }
    if (this.pc === link && this.config?.fallback === 'wss') {
      this.fallback();
      link.close();
    }
  }

  connect(): Promise<Link> {
    if (this.disposed) return Promise.reject(new ConnectionLost());
    if (this.site) return Promise.resolve(this.site);
    if (this.pending) return this.pending;
    if (this.pc?.connectionState === 'connected') return Promise.resolve(this.pc);
    if (this.pc) {
      const previous = this.pc;
      this.pc = undefined;
      previous.onconnectionstatechange = null;
      previous.close();
    }
    this.set('connecting');
    const generation = this.generation;
    const start = this.establish().catch((error) => {
      if (this.generation !== generation || this.config?.fallback !== 'wss' || terminal(error))
        throw error;
      return this.fallback();
    });
    this.pending = start;
    const release = () => {
      if (this.pending === start) this.pending = undefined;
    };
    void start.then(release, () => {
      if (this.pending === start) this.set('failed');
      release();
    });
    return start;
  }
  receive(path: string, write: (chunk: Uint8Array<ArrayBuffer>) => void, options: TransferOptions = {}) {
    const generation = this.generation;
    const transfer = (link: Link) => this.transfer(link, path, write, options);
    const program = Effect.flatMap(fromPromise(() => this.connect()), link =>
      Effect.catch(transfer(link), error => {
        if (generation !== this.generation || !(error instanceof ConnectionLost)) return Effect.fail(error);
        this.lost(link);
        const retry = this.site;
        // Only readers with an explicit reset operation may restart once.
        if (!retry || retry === link || options.upload || options.simulation || !options.restart)
          return Effect.fail(error);
        options.restart();
        options.progress?.(0);
        return Effect.tapError(transfer(retry), reason => Effect.sync(() => {
          if (reason instanceof ConnectionLost) this.lost(retry);
        }));
      }),
    );
    // Native WebRTC close events can arrive late or never arrive for a
    // negotiating channel. Abandon all pending reads when its account leaves.
    const signal = options.signal
      ? AbortSignal.any([this.transfers.signal, options.signal]) : this.transfers.signal;
    return run(program, signal);
  }

  private transfer(
    link: Link, path: string, write: (chunk: Uint8Array<ArrayBuffer>) => void,
    options: TransferOptions,
  ) {
    const open = attempt(() => link.createDataChannel('arena-file', {ordered:true})).pipe(
      Effect.mapError(error => error instanceof DOMException ? new ConnectionLost() : error),
    );
    return Effect.acquireUseRelease(open, dc => {
      dc.binaryType = 'arraybuffer';
      const ready = withDeadline(channelReady(dc), 8500).pipe(
        Effect.mapError(error => error instanceof DOMException && !isOpen(dc) ? new ConnectionLost() : error),
      );
      return Effect.andThen(ready, fromPromise(signal => {
        this.online(link);
        // Preserve synchronous cancellation inside a chunk consumer.
        const abort = options.signal ? AbortSignal.any([signal, options.signal]) : signal;
        return exchange(dc, path, write, options, abort);
      }));
    }, dc => Effect.sync(() => {
      dc.onmessage = dc.onclose = dc.onerror = dc.onopen = null;
      dc.close();
    }));
  }
  async buffer(path: string, options: TransferOptions = {}) {
    if (options.expected !== undefined) {
      const data = new Uint8Array(options.expected);
      let pos = 0;
      await this.receive(
        path,
        (chunk) => {
          data.set(chunk, pos);
          pos += chunk.length;
        },
        { ...options, restart: () => { pos = 0; } },
      );
      return data.buffer;
    }
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    await this.receive(path, (chunk) => chunks.push(chunk), { ...options, restart: () => { chunks.length = 0; } });
    return new Blob(chunks).arrayBuffer();
  }
  async json<T>(path: string, options: TransferOptions = {}) {
    const buf = await this.buffer(path, { limit: 16 * 1024 * 1024, ...options });
    return JSON.parse(new TextDecoder().decode(buf)) as T;
  }
}

function exchange(
  dc: OrderedChannel,
  path: string,
  write: (chunk: Uint8Array<ArrayBuffer>) => void,
  options: TransferOptions,
  signal: AbortSignal,
) {
  return new Promise<number>((resolve, reject) => {
    const { expected, progress, upload, simulation, offset } = options;
    const maximum = Math.min(expected ?? options.limit ?? 512 * 1024 * 1024, options.limit ?? Infinity);
    let done = 0,
      declared = -1,
      started = false,
      settled = false;
    let uploading: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const sum = sha256.create();
    const gzip = typeof DecompressionStream !== 'undefined';
    let writer: WritableStreamDefaultWriter<BufferSource> | undefined;
    let decoded: Promise<void> | undefined;
    let finalizing = false;
    const abort = () => finish(signal.reason);
    function finish(...failure: [] | [unknown]) {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      clearTimeout(timer);
      // A server can reject an upload while slice() or backpressure is
      // pending. A completed exchange must never send another buffered piece.
      uploading?.abort();
      if (failure.length) {
        void writer?.abort().catch(() => {});
        reject(failure[0]);
      } else resolve(done);
    }
    function accept(chunk: Uint8Array<ArrayBuffer>) {
      if (settled) return;
      done += chunk.byteLength;
      if (done > maximum || (declared >= 0 && done > declared))
        throw new ProtocolError({reason:'size', message:'文件超出预期大小'});
      sum.update(chunk);
      write(chunk);
      if (!settled && !upload) progress?.(done);
    }
    async function readDecoded(stream: ReadableStream<Uint8Array<ArrayBuffer>>) {
      const reader = stream.getReader();
      try {
        while (!settled) {
          const { value, done } = await reader.read();
          if (done) return;
          accept(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    }
    function invalidGzip() {
      finish(new ProtocolError({reason:'compression', message:'传输数据解压失败，请重试'}));
    }
    async function verify(frame: { done: number; sha256: string }) {
      if (writer) {
        await writer.close();
        await decoded;
      }
      if (settled) return;
      if (
        frame.done !== done ||
        (declared >= 0 && declared !== done) ||
        (expected !== undefined && expected !== done)
      )
        throw new ProtocolError({reason:'size', message:'文件不完整，请重试'});
      const digest = bytesToHex(sum.digest());
      if (frame.sha256 !== digest || (options.hash && options.hash !== digest))
        throw new ProtocolError({reason:'integrity', message:'文件校验失败，请刷新资源库后重试'});
      finish();
    }
    const stall = () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(new ConnectionLost('传输超时，请重试')), simulation || upload ? 190000 : 35000);
    };
    const interrupted = () => {
      if (!finalizing) finish(new ConnectionLost('传输已中断，请重试'));
    };
    dc.onclose = dc.onerror = interrupted;
    dc.onmessage = ({ data }) => {
      if (settled || finalizing) return;
      try {
        stall();
        if (typeof data === 'string') {
          const frame = parseControl(data);
          if (!started) {
            if (!isHeader(frame)) throw new ProtocolError({reason:'format', message:'传输数据格式无效'});
            if (frame.status === 100 && upload && !uploading) {
              uploading = new AbortController();
              void sendFile(dc, upload, uploading.signal, progress).catch(err => finish(err));
              return;
            }
            if (frame.status !== 200) throw checkCode(frame.status);
            declared = frame.size ?? 0;
            if (options.limit !== undefined && declared > options.limit)
              throw new ProtocolError({reason:'size', message:'文件超出预期大小'});
            if (expected !== undefined && declared >= 0 && declared !== expected)
              throw new ProtocolError({reason:'size', message:'文件大小与资源清单不一致'});
            if (frame.gzip) {
              if (!gzip) throw new ProtocolError({reason:'compression', message:'当前浏览器不支持流式解压'});
              const stream = new DecompressionStream('gzip');
              writer = stream.writable.getWriter();
              decoded = readDecoded(stream.readable);
              void decoded.catch(invalidGzip);
            }
            started = true;
            return;
          }
          if (!isTrailer(frame)) throw new ProtocolError({reason:'format', message:'传输数据格式无效'});
          finalizing = true;
          void verify(frame).catch((e) => finish(e));
          return;
        }
        if (!started || !(data instanceof ArrayBuffer)) throw new ProtocolError({reason:'format', message:'传输数据格式无效'});
        // Node 22's Web Streams implementation requires an ArrayBufferView.
        // Use the same zero-copy view in browsers for both transport modes.
        const chunk = new Uint8Array(data);
        if (writer) void writer.write(chunk).catch(invalidGzip);
        else accept(chunk);
      } catch (error) {
        finish(error);
      }
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    stall();
    try {
      dc.send(JSON.stringify({ path, upload: upload?.size, simulation, offset, gzip }));
    } catch {
      interrupted();
    }
  });
}
async function sendFile(dc: OrderedChannel, file: File, signal: AbortSignal, progress?: (n: number) => void) {
  if ('bufferedAmountLowThreshold' in dc) dc.bufferedAmountLowThreshold = 256 * 1024;
  for (let pos = 0; pos < file.size;) {
    signal.throwIfAborted();
    const piece = new Uint8Array(await file.slice(pos, pos + 1024 * 1024).arrayBuffer());
    signal.throwIfAborted();
    for (let i = 0; i < piece.length; i += 16384) {
      while (dc.bufferedAmount > 1024 * 1024) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => finish(false), 20000);
          const poll = 'bufferedAmountLowThreshold' in dc ? undefined : setInterval(() => {
            if (dc.bufferedAmount < 256 * 1024) finish(true);
          }, 20);
          const ok = () => finish(true),
            end = () => finish(false);
          function finish(success: boolean) {
            clearTimeout(timer);
            clearInterval(poll);
            dc.removeEventListener('bufferedamountlow', ok);
            dc.removeEventListener('close', end);
            signal.removeEventListener('abort', end);
            if (success) resolve();
            else reject(Error('上传已中断，请重试'));
          }
          dc.addEventListener('bufferedamountlow', ok, { once: true });
          dc.addEventListener('close', end, { once: true });
          signal.addEventListener('abort', end, { once: true });
          if (signal.aborted || isClosed(dc)) end();
          else if (dc.bufferedAmount <= 256 * 1024) ok();
        });
      }
      signal.throwIfAborted();
      dc.send(piece.subarray(i, i + 16384));
    }
    pos += piece.length;
    signal.throwIfAborted();
    progress?.(pos);
  }
}
