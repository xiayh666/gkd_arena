import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as Schema from 'effect/Schema';
import {attempt, poll} from '../core/tasks';
import {busName,type Packet} from './can';
import {channelFailure, channelTimeout} from './agentChannel';
import {decodeBenchReply, validBenchMessage, type BenchMessage, type BenchReply} from './heavy/protocol';
import {decodeProgramEvent, validProgramMessage, type ProgramEvent, type ProgramMessage} from './programProtocol';
export type {ProgramEvent, ProgramMessage, ProgramRelease, InstalledProgram} from './programProtocol';

export type AgentInfo={version:string;arch:string;managed:boolean;signer?:string};
export type AgentRelease={version:string;arch:string;size:number;sha256:string;signer:string;signature:string};
export type Shortcut={id:string;name:string};
export type Status={
  phase:'offline'|'connecting'|'connected';error?:string;
  buses:string[];shortcuts:Shortcut[];agent?:AgentInfo;heavyLeft?:boolean;programs?:boolean;programSigner?:string;
};
type Message =
 | BenchMessage
 | ProgramMessage
 | {type:'terminal.open'|'terminal.resize';cols:number;rows:number}
 | {type:'terminal.close'|'can.stop'|'shortcut.stop'|'ping'}
 | {type:'can.start';buses:string[]}
 | {type:'shortcut.run';id:string}
 | {type:'update.begin';release:AgentRelease}
 | {type:'update.commit'};
export type AgentEvent =
 | BenchReply
 | ProgramEvent
 | {type:'can'|'terminal'|'shortcut';state:string}
 | {type:'frames'}&Packet
 | {type:'binary';data:Uint8Array}
 | {type:'output';text:string}
 | {type:'update';state:string;bytes?:number}
 | {type:'offline';reason?:string};
type Listener=(e:AgentEvent)=>void;
export const offline:Status={phase:'offline',buses:[],shortcuts:[]};

export interface AgentLink {
  snapshot(): Status;
  subscribe(fn: () => void): () => void;
  listen(fn: Listener): () => void;
  send(message: Message | Uint8Array): boolean;
  connect(mode?: 'heavy'|'program'): Effect.Effect<void>;
  disconnect(error?: string): void;
}

type Socket = Pick<WebSocket, 'send' | 'close' | 'onopen' | 'onerror' | 'onmessage' | 'onclose'
  | 'readyState' | 'bufferedAmount' | 'binaryType'>;
export interface AgentPorts {
  readonly user: string;
  readonly authorize: Effect.Effect<string, Error>;
  open(): Socket;
}

const ready = Schema.is(Schema.Struct({
  version: Schema.Literal(1),
  heavyLeft:Schema.optional(Schema.Boolean),
  programs:Schema.optional(Schema.Boolean),
  programSigner:Schema.optional(Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/))),
  buses: Schema.mutable(Schema.Array(Schema.String.check(Schema.isPattern(busName))).check(Schema.isMaxLength(8))),
  shortcuts: Schema.mutable(Schema.Array(Schema.Struct({id:Schema.String, name:Schema.String})).check(Schema.isMaxLength(32))),
  agent: Schema.optional(Schema.Struct({
    version:Schema.String.check(Schema.isMaxLength(32)),
    arch:Schema.String.check(Schema.isPattern(/^[a-z0-9_]{1,16}$/)),
    managed:Schema.Boolean, signer:Schema.optional(Schema.String),
  })),
}));

// A link belongs to one device revision. The credential read, handshake,
// heartbeat and socket end with its owner. Only the operator can reconnect.
export const openAgent = Effect.fn('Vehicle.openAgent')(function*(ports: AgentPorts) {
  const opening = yield* FiberHandle.makeRuntime<never>();
  const pulse = yield* FiberHandle.makeRuntime<never>();
  const clock = yield* Clock.Clock;
  const listeners = new Set<Listener>(), changes = new Set<() => void>();
  let state = offline, closed = false, heavy = false, program = false;
  // Agent v1 does not attach IDs to CAN batches. Serialize an explicit
  // restart behind the previous channel's final event, even across panels.
  let stoppingCapture = false;
  let restart: Extract<Message,{type:'can.start'}> | undefined;
  let socket: Socket | undefined, generation = 0, last = 0;
  const notify = (event: AgentEvent) => { for (const listener of listeners) listener(event); };
  const update = (status: Status) => { state = status; for (const changed of changes) changed(); };

  function disconnect(error?: string) {
    if (state.phase === 'offline' && !socket) return;
    generation++;
    stoppingCapture = false;
    restart = undefined;
    const ws = socket;
    socket = undefined;
    opening(Effect.void);
    pulse(Effect.void);
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      ws.close();
    }
    update({...offline, error});
    notify({type:'offline', reason:error});
  }

  function send(message: Message | Uint8Array) {
    const ws = socket;
    if (!ws || closed || state.phase !== 'connected' || ws.readyState !== 1) return false;
    if (heavy && (message instanceof Uint8Array || (message.type !== 'bench' && message.type !== 'ping'))) return false;
    if (program && (!state.programs || !state.programSigner)) return false;
    if (!(message instanceof Uint8Array)) {
      if (program ? message.type !== 'ping' && !validProgramMessage(message) : message.type.startsWith('program.')) return false;
      if (message.type === 'bench') {
        if (!heavy || !state.heavyLeft || !validBenchMessage(message)) return false;
        if (ws.bufferedAmount && message.request.action !== 'release') return false;
      }
      if (message.type === 'can.start' && stoppingCapture) {
        if (restart) return false;
        restart = {type:'can.start', buses:[...message.buses]};
        return true;
      }
      if (message.type === 'can.stop') {
        restart = undefined;
        if (stoppingCapture) return true;
        stoppingCapture = true;
      }
    }
    if (ws.bufferedAmount > 512 * 1024) {
      disconnect('连接繁忙，已停止发送。');
      return false;
    }
    try {
      if (message instanceof Uint8Array) {
        for (let i = 0; i < message.length; i += 16384) ws.send(message.slice(i, i + 16384));
      } else {
        const text = JSON.stringify(message);
        if (message.type === 'bench' && new TextEncoder().encode(text).length > 2048) return false;
        ws.send(text);
      }
      return true;
    } catch {
      disconnect('连接已关闭。');
      return false;
    }
  }

  function attach(password: string) {
    const ws = socket = ports.open();
    ws.binaryType = 'arraybuffer';
    let opened=false;
    const timeout = () => disconnect(state.phase==='connected'?'NUC 未响应，连接已关闭。':
      opened?'WSS 通道已建立，SSH 登录未响应。请检查 NUC 上的 SSH 服务。':channelTimeout);
    pulse(Effect.delay(Effect.sync(() => { if (socket === ws) timeout(); }), 20_000));
    const heartbeat = Effect.sync(() => {
      if (socket !== ws) return;
      if (heavy && clock.currentTimeMillisUnsafe() - last < 10_000) return;
      if (clock.currentTimeMillisUnsafe() - last >= 65_000 || !send({type:'ping'})) timeout();
    });
    ws.onopen = () => {
      if (socket !== ws) return;
      ws.onopen = null;
      opened=true;
      try {
        ws.send(JSON.stringify({type:'login', user:ports.user, password}));
      } catch { disconnect('WSS 通道已关闭，未完成 SSH 登录。'); }
      finally { password = ''; }
    };
    ws.onerror = ws.onclose = () => {
      if (socket === ws) disconnect(state.phase==='connected'?'NUC 连接已断开。':
        opened?'WSS 通道已断开，未完成 SSH 登录。':channelFailure);
    };
    ws.onmessage = ({data}) => {
      if (socket !== ws) return;
      last = clock.currentTimeMillisUnsafe();
      try {
        if (data instanceof ArrayBuffer) {
          if (heavy || program || data.byteLength > 32768 || state.phase !== 'connected') throw Error();
          return notify({type:'binary', data:new Uint8Array(data)});
        }
        if (typeof data !== 'string' || data.length > 256 * 1024) throw Error();
        const msg = JSON.parse(data);
        if (msg.type === 'connection') {
          if (msg.state === 'pong') return;
          return disconnect(msg.state === 'denied'
            ? 'SSH 登录失败，请核对用户名、密码及 NUC 主机公钥。连续失败后请稍后重试。' : 'Agent 拒绝了本次请求。');
        }
        if (msg.type === 'ready' && state.phase === 'connecting') {
          if (!ready(msg) || (msg.agent?.managed && !/^[a-f0-9]{32}$/.test(msg.agent.signer ?? ''))) throw Error();
          pulse(Effect.delay(poll(heartbeat, 10_000), 10_000));
          return update({phase:'connected', buses:msg.buses, shortcuts:msg.shortcuts, agent:msg.agent,
            heavyLeft:msg.heavyLeft, programs:msg.programs, programSigner:msg.programSigner});
        }
        if (program) {
          const reply = decodeProgramEvent(msg);
          if (state.phase !== 'connected' || !state.programs || !state.programSigner || !reply) throw Error();
          return notify(reply);
        }
        if (heavy) {
          if (state.phase !== 'connected' || !state.heavyLeft || data.length > 4096 ||
              new TextEncoder().encode(data).length > 4096) throw Error();
          const reply = decodeBenchReply(msg);
          if (!reply) throw Error();
          return notify(reply);
        }
        if (state.phase !== 'connected' || !['terminal','frames','can','shortcut','output','update'].includes(msg.type) ||
            (msg.type !== 'frames' && msg.type !== 'output' && typeof msg.state !== 'string') ||
            (msg.type === 'update' && msg.bytes !== undefined && !Number.isSafeInteger(msg.bytes)) ||
            (msg.type === 'output' && typeof msg.text !== 'string')) throw Error();
        if (stoppingCapture && (msg.type === 'frames' || msg.type === 'can')) {
          if (msg.type === 'can' && msg.state !== 'connected') {
            stoppingCapture = false;
            const next = restart;
            restart = undefined;
            if (next && !send(next) && socket === ws) notify({type:'can', state:'failed'});
          }
          return;
        }
        notify(msg);
      } catch { disconnect('Agent 数据格式异常，已断开。'); }
    };
  }

  const connect = Effect.fn('Vehicle.connect')(function*(mode?: 'heavy'|'program') {
    if (closed || state.phase !== 'offline') return;
    heavy = mode === 'heavy';
    program = mode === 'program';
    const owner = ++generation;
    update({...offline, phase:'connecting'});
    if (closed || generation !== owner) return;
    const start = Effect.flatMap(ports.authorize, input =>
      Effect.mapError(attempt(() => { if (!closed && generation === owner) attach(input); }),()=>Error(channelFailure)));
    const fiber = opening(Effect.catch(start, error => Effect.sync(() => {
      if (generation === owner) disconnect(error.name === 'Error' ? error.message : channelFailure);
    })));
    if (closed || generation !== owner) yield* Fiber.interrupt(fiber);
    else yield* Fiber.await(fiber);
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    closed = true;
    disconnect();
    listeners.clear();
    changes.clear();
  }));
  return {
    snapshot:() => state,
    subscribe(fn) { if (!closed) changes.add(fn); return () => { changes.delete(fn); }; },
    listen(fn) { if (!closed) listeners.add(fn); return () => { listeners.delete(fn); }; },
    connect, disconnect, send,
  } satisfies AgentLink;
});
