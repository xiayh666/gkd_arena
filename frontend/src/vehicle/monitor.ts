import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {listen, subscribe} from '../core/lifetime';
import {attempt, fromPromise, poll} from '../core/tasks';
import type {AgentEvent} from './agent';
import {busName, emptySnapshot, maxFileBytes, parseTrace, Trace, traceLine, validPacket, type Frame} from './can';
import type {Binding} from './feedback';
import {MotorTrace} from './motorTrace';
import type {CaptureLink, CaptureSource} from './simulation';

type State='idle'|'connecting'|'connected'|'stopped'|'replay';
type Replay={file:string;frames:Frame[];invalid:number;duration:number};
const failures:Record<string,string>={
  no_candump:'NUC 上找不到 candump。请在 SSH 终端确认已安装 can-utils。',
  simulation_failed:'仿真 CAN 不可用，请检查场景是否仍在运行、后端是否已更新。',
  browser_failed:'浏览器仿真已中断，请检查所选机器人和场景状态后重新采集。',
  busy:'当前连接已在采集。',
  failed:'采集未启动，请检查 SSH 账户权限。',
  invalid:'请选择 NUC 已开放的总线。',
  disconnected:'采集连接已关闭，已保留最后收到的帧。',
  bus_failed:'NUC 上的 candump 已退出，请检查所选总线是否存在并可读。',
};

export interface MonitorState {
  state: State;
  snapshot: ReturnType<MotorTrace['snapshot']>;
  paused: boolean;
  error: string;
  record?: Replay;
  cursor: number;
  playing: boolean;
}
export const idleMonitor = (): MonitorState => ({
  state:'idle', snapshot:{...emptySnapshot(),motors:new Map()}, paused:false, error:'', cursor:0, playing:false,
});

interface Capture {buses: Set<string>; seq: number; dropped: number; invalid: number; ready: boolean}
type Log = Pick<File, 'size' | 'name' | 'text'>;
const readLog = Effect.fn('Monitor.readLog')(function*(file: Log) {
  if (file.size > maxFileBytes) return yield* Effect.fail(Error('记录超过 24 MB，请截取一段再打开。'));
  const text = yield* fromPromise(() => file.text());
  const {frames, invalid} = yield* attempt(() => parseTrace(text));
  return {file:file.name, frames, invalid, duration:(frames.at(-1)!.us - frames[0].us) / 1000};
});

// One scope per selected source, shared by the frame and motor inspectors.
// Keep packet validation and the bounded trace synchronous. Only snapshots
// cross the UI boundary, at most once per tick during a continuous capture.
export const openMonitor = Effect.fn('Vehicle.openMonitor')(function*(
  link: CaptureLink, events: EventTarget, download: (blob:Blob, name:string) => Effect.Effect<string, Error>,
  mapping:Binding[]=[],
) {
  const timer = yield* FiberHandle.makeRuntime<never>();
  const deliver = yield* FiberHandle.makeRuntime<never>();
  const loading = yield* FiberHandle.makeRuntime<never>();
  const callback = yield* FiberSet.makeRuntime();
  const clock = yield* Clock.Clock;
  let view = idleMonitor();
  const state = yield* SubscriptionRef.make(view);
  let trace = new MotorTrace(mapping), held: Trace | undefined;
  let stream: Capture | undefined;
  let index = 0, closed = false;
  function update(patch: Partial<MonitorState>) {
    if (!closed) callback(SubscriptionRef.set(state, view = {...view, ...patch}));
  }
  const error = (error: string) => update({error});
  function finish(reason = '', requestStop = false) {
    if (!stream) return;
    // A stop may synchronously elicit a final packet. Retire its owner first.
    stream = held = undefined;
    timer(Effect.void);
    if (requestStop) link.send({type:'can.stop'});
    // A synchronous capture refusal can arrive before connect() returns.
    // Never relabel an imported recording as the selected live source.
    if(view.record)trace=new MotorTrace(mapping);
    update({state:'stopped', paused:false, playing:false, record:undefined, cursor:0,
      snapshot:trace.snapshot(clock.currentTimeMillisUnsafe()), error:reason});
  }
  const stop = () => finish('', true);
  function receive(packet: AgentEvent) {
    const current = stream;
    if (!current) return;
    if (packet.type === 'offline') return finish(packet.reason ? failures.disconnected : '');
    if (packet.type === 'can') {
      if (packet.state !== 'connected' || current.ready)
        return finish(packet.state === 'stopped' ? '' : failures[packet.state] ?? failures.failed);
      current.ready = true;
      held = undefined;
      trace = new MotorTrace(mapping);
      update({...idleMonitor(), state:'connected', record:undefined});
      timer(Effect.delay(poll(Effect.sync(() => {
        if (stream === current && !held) update({snapshot:trace.snapshot(clock.currentTimeMillisUnsafe())});
      }), 100), 100));
      return;
    }
    if (packet.type !== 'frames') return;
    if (!current.ready || !validPacket(packet, current.seq) ||
        packet.dropped < current.dropped || packet.invalid < current.invalid ||
        !packet.rows.every(frame => current.buses.has(frame.bus)))
      return finish('收到无法验证的采集数据，已停止读取。', true);
    current.seq = packet.seq;
    current.dropped = trace.dropped = packet.dropped;
    current.invalid = trace.invalid = packet.invalid;
    const now = clock.currentTimeMillisUnsafe();
    for (const frame of packet.rows) trace.add(frame, now);
  }
  function connect(buses: string[]) {
    if (stream || closed) return;
    const selected = new Set(buses);
    if (!buses.length || buses.length > 8 || selected.size !== buses.length || buses.some(b => !busName.test(b)))
      return error('请选择 1 到 8 个有效总线接口。');
    const pending: Capture = {buses:selected, seq:0, dropped:0, invalid:0, ready:false};
    stream = pending;
    if (!link.send({type:'can.start', buses})) {
      stream = undefined;
      return error('当前数据来源暂不可用，请重新选择。');
    }
    loading(Effect.void);
    if (stream !== pending || pending.ready) return;
    timer(Effect.void);
    trace=new MotorTrace(mapping);
    update({...idleMonitor(),state:'connecting',record:undefined});
  }
  function freeze() {
    if (!stream?.ready) return;
    if (held) held = undefined;
    else {
      held = new Trace();
      for (const frame of trace.frames()) held.add(frame, 0);
    }
    update({paused:!!held, snapshot:trace.snapshot(clock.currentTimeMillisUnsafe())});
  }
  function clear() {
    loading(Effect.void);
    if (!stream) timer(Effect.void);
    trace = new MotorTrace(mapping);
    held = undefined;
    update({...idleMonitor(), state:stream ? view.state : 'idle', record:undefined});
  }

  function seek(record: Replay, at: number, playing = false) {
    const cursor = Math.min(record.duration, Math.max(0, at));
    if (cursor < view.cursor || !index) {
      trace = new MotorTrace(mapping,record.frames.length);
      trace.invalid = record.invalid;
      index = 0;
    }
    const start = record.frames[0].us;
    while (index < record.frames.length) {
      const frame = record.frames[index];
      const position = (frame.us - start) / 1000;
      if (position > cursor) break;
      trace.add(frame, position);
      index++;
    }
    update({state:'replay', record, cursor, playing:playing && cursor < record.duration,
      paused:false, snapshot:trace.snapshot(cursor)});
  }
  function stopReplay() {
    if (!view.playing) return;
    timer(Effect.void);
    update({playing:false});
  }
  function scrub(position: number) {
    if (!view.record) return;
    timer(Effect.void);
    seek(view.record, position);
  }
  function togglePlay() {
    const {record, cursor, playing} = view;
    if (!record?.duration || closed) return;
    if (playing) return stopReplay();
    const offset = cursor >= record.duration ? 0 : cursor;
    const start = clock.currentTimeMillisUnsafe() - offset;
    seek(record, offset, true);
    const tick = Effect.delay(Effect.sync(() => {
      if (view.playing && view.record === record) seek(record, clock.currentTimeMillisUnsafe() - start, true);
      return view.playing && view.record === record;
    }), 50);
    timer(Effect.repeat(tick, {while: active => active}));
  }
  const openLog = Effect.fn('Vehicle.openLog')(function*(file: Log) {
    if (stream || closed) return;
    const job = Effect.match(readLog(file), {
      onSuccess(record) {
        timer(Effect.void);
        held = undefined;
        index = 0;
        view = idleMonitor();
        seek(record, record.duration);
      },
      onFailure: reason => error(reason.message || '无法读取日志'),
    });
    yield* Fiber.await(loading(job));
  });
  function save() {
    const rows = view.record?.frames ?? (held ?? trace).frames();
    if (!rows.length || closed) return;
    const exportLog = attempt(() => new Blob([rows.map(traceLine).join('\n') + '\n'], {type:'text/plain'}));
    deliver(exportLog.pipe(
      Effect.flatMap(blob => download(blob, 'arena-can-' + clock.currentTimeMillisUnsafe() + '.log')),
      Effect.catch(reason => Effect.sync(() => error(reason.message))),
    ));
  }

  yield* Effect.addFinalizer(() => Effect.sync(() => {
    closed = true;
    loading(Effect.void);
    if (stream) link.send({type:'can.stop'});
    stream = held = undefined;
  }));
  yield* subscribe(() => link.listen(receive));
  yield* listen(events, 'pagehide', () => { loading(Effect.void); deliver(Effect.void); stop(); stopReplay(); });
  return {
    changes:SubscriptionRef.changes(state), snapshot:SubscriptionRef.get(state),
    connect:(buses: string[]) => Effect.sync(() => connect(buses)),
    stop:Effect.sync(stop), stopReplay:Effect.sync(stopReplay), freeze:Effect.sync(freeze), clear:Effect.sync(clear),
    save:Effect.sync(save), togglePlay:Effect.sync(togglePlay), dismiss:Effect.sync(() => error('')),
    openLog, scrub:(position: number) => Effect.sync(() => scrub(position)),
    series:(key: string) => closed ? [] : (held ?? trace).series(key),
  };
});
export type MonitorPort = Effect.Success<ReturnType<typeof openMonitor>>;
export class CanMonitor extends Context.Service<CanMonitor, MonitorPort>()('arena/CanMonitor') {}
export const monitorLayer = (source: CaptureSource, events: EventTarget, download: Parameters<typeof openMonitor>[2],mapping:Binding[]) =>
  Layer.effect(CanMonitor, Effect.flatMap(source, link => openMonitor(link, events, download,mapping)));
