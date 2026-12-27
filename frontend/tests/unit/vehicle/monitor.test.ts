import * as Effect from 'effect/Effect';
import {afterEach, expect, test, vi} from 'vitest';
import {lifetime} from '@/core/lifetime';
import type {AgentEvent} from '@/vehicle/agent';
import {frameKey} from '@/vehicle/can';
import {bindings} from '@/vehicle/feedback';
import type {Definition,DeviceModel} from '@/api';
import {openMonitor, type MonitorPort} from '@/vehicle/monitor';
import type {CaptureLink} from '@/vehicle/simulation';

const frame = {us:1, bus:'can0', id:1, data:'AB'};
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
});

function fixture(accept = true, response = 'connected') {
  let listener: ((event: AgentEvent) => void) | undefined;
  const events = new EventTarget();
  const sent: string[] = [];
  const link: CaptureLink = {
    listen(fn) { listener = fn; return () => { listener = undefined; }; },
    send(msg) {
      if (msg instanceof Uint8Array) throw Error('unexpected binary frame');
      sent.push(msg.type);
      if (msg.type === 'can.start' && accept) listener?.({type:'can', state:response});
      if (msg.type === 'can.stop') listener?.({type:'can', state:'stopped'});
      return accept;
    },
  };
  let monitor!: MonitorPort;
  const close = lifetime(Effect.gen(function*() {
    monitor = yield* openMonitor(link, events, (_, name) => Effect.succeed(name));
  }));
  const port = {
    connect:(buses:string[]) => Effect.runSync(monitor.connect(buses)),
    clear:() => Effect.runSync(monitor.clear),
    freeze:() => Effect.runSync(monitor.freeze),
    togglePlay:() => Effect.runSync(monitor.togglePlay),
    scrub:(position:number) => Effect.runSync(monitor.scrub(position)),
    openLog:(file: Parameters<MonitorPort['openLog']>[0]) => Effect.runPromise(monitor.openLog(file)),
    series:monitor.series,
  };
  stops.push(close);
  return {port, close, sent, events, view: () => Effect.runSync(monitor.snapshot), listening: () => !!listener,
    packet: (seq: number, dropped = 0, bus = 'can0') =>
      listener?.({type:'frames', seq, dropped, invalid:0, rows:[{...frame, us:seq, bus}]})};
}

test('capture is explicit, handles synchronous replies, and freeze only holds the inspector', () => {
  const m = fixture();
  expect(m.sent).toEqual([]);
  m.port.connect(['can0']);
  m.port.connect(['can1']);
  expect(m.view().state).toBe('connected');
  m.packet(1);
  m.port.freeze();
  m.packet(2);
  expect(m.view().snapshot.total).toBe(1);
  expect(m.port.series(frameKey(frame))).toHaveLength(1);
  m.port.freeze();
  expect(m.view().snapshot.total).toBe(2);
  expect(m.port.series(frameKey(frame))).toHaveLength(2);
  m.events.dispatchEvent(new Event('pagehide'));
  m.close();
  expect(m.sent).toEqual(['can.start','can.stop']);
  expect(m.listening()).toBe(false);
});

test('a rejected start leaves no pending stream and duplicate buses are rejected locally', () => {
  const m = fixture(false);
  m.port.connect(['can0','can0']);
  expect(m.sent).toEqual([]);
  m.port.connect(['can0']);
  expect(m.view().state).toBe('idle');
  expect(m.view().error).toContain('不可用');
  m.close();
  expect(m.sent).toEqual(['can.start']);
});

test.each([[3, 1, 'can0'], [2, 0, 'can0'], [2, 1, 'can1']] as const)(
  'clearing the display does not reset integrity checks (%s %s %s)', (seq, dropped, bus) => {
    const m = fixture();
    m.port.connect(['can0']);
    m.packet(1, 1);
    m.port.clear();
    m.packet(seq, dropped, bus);
    expect(m.view()).toMatchObject({state:'stopped', error:expect.stringContaining('无法验证')});
    expect(m.sent).toEqual(['can.start','can.stop']);
    m.packet(2, 1);
    expect(m.view().snapshot.total).toBe(0);
  },
);

test('a synchronous capture failure ends playback just like an asynchronous failure', async () => {
  const m = fixture(true, 'browser_failed');
  await m.port.openLog({name:'record', size:48, text:async () => '(0.000000) can0 001#AB\n(1.000000) can0 001#CD'});
  m.port.togglePlay();
  expect(m.view().playing).toBe(true);
  m.port.connect(['can0']);
  expect(m.view()).toMatchObject({state:'stopped', playing:false, cursor:0, error:expect.stringContaining('仿真已中断')});
  expect(m.view().record).toBeUndefined();
  expect(m.view().snapshot.total).toBe(0);
  expect(m.port.series(frameKey(frame))).toEqual([]);
  m.port.togglePlay();
  expect(m.view().playing).toBe(false);
});

test('only the latest log can publish, and backward seeking rebuilds a bounded trace', async () => {
  const m = fixture();
  let done!: (value: string) => void;
  const first = m.port.openLog({name:'previous', size:10, text:() => new Promise(resolve => {done=resolve;})});
  await m.port.openLog({name:'selected', size:48, text:async () => '(0.000000) can0 001#AB\n(1.000000) can0 001#CD'});
  done('(0.0) can0 011#AC');
  await first;
  expect(m.view().record?.file).toBe('selected');
  expect(m.view().snapshot.total).toBe(2);
  m.port.scrub(500);
  expect(m.view().snapshot.total).toBe(1);
  m.port.togglePlay();
  expect(m.view().playing).toBe(true);
  m.events.dispatchEvent(new Event('pagehide'));
  expect(m.view().playing).toBe(false);
  m.port.clear();
  expect(m.view().record).toBeUndefined();
  expect(m.sent).toEqual([]);
});

test('export uses the injected destination and releases an unfinished export on page exit', async () => {
  const cancelled = vi.fn(), events = new EventTarget();
  const download = vi.fn((_blob:Blob,_name:string) => Effect.ensuring(Effect.never, Effect.sync(cancelled)));
  const link: CaptureLink = {listen:() => () => {}, send:vi.fn()};
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const monitor = yield* openMonitor(link, events, download);
    yield* monitor.openLog({name:'example', size:20, text:async () => '(0.000000) can0 001#AB'});
    yield* monitor.save;
    expect(download).toHaveBeenCalledOnce();
    const [blob, name] = download.mock.calls[0];
    expect(name).toMatch(/^arena-can-\d+\.log$/);
    expect(yield* Effect.promise(() => blob.text())).toBe('(0.000000) can0 001#AB\n');
    events.dispatchEvent(new Event('pagehide'));
    expect(cancelled).toHaveBeenCalledOnce();
  })));
  expect(link.send).not.toHaveBeenCalled();
});

test('seeking a log rebuilds motor history without carrying future commands or replies backwards',async()=>{
  const model={name:'DM_J4310',protocol:'float_velocity',parameters:{
    command_base:512,position_range_rad:12.5,velocity_range_rad_s:30,torque_range_nm:10,
  }} as unknown as DeviceModel;
  const mapping=bindings({motors:[{name:'arm',joint:'elbow',model:model.name,id:3,bus:'can0',feedback:{master_id:21}}]} as Definition,[model]);
  const link: CaptureLink={listen:()=>()=>{},send:vi.fn()};
  const log=[
    '(0.000000) can0 015#1380008008001919',
    '(0.001000) can0 203#0000003F',
    '(0.002000) can0 7FF#0300330A',
    '(0.003000) can0 015#0300330A03000000',
  ].join('\n');
  await Effect.runPromise(Effect.scoped(Effect.gen(function*(){
    const monitor=yield* openMonitor(link,new EventTarget(),(_,name)=>Effect.succeed(name),mapping);
    yield* monitor.openLog({name:'arm.log',size:log.length,text:async()=>log});
    const last=(yield* monitor.snapshot).snapshot.motors.get(mapping[0]);
    expect(last).toMatchObject({feedback:{seen:0},command:{seen:1,mode:'velocity'},modeReply:{seen:3,mode:'velocity'}});
    yield* monitor.scrub(0);
    const first=(yield* monitor.snapshot).snapshot.motors.get(mapping[0]);
    expect(first?.feedback).toEqual(last?.feedback);
    expect(first?.command).toBeUndefined();
    expect(first?.modeReply).toBeUndefined();
    yield* monitor.scrub(3);
    expect((yield* monitor.snapshot).snapshot.motors.get(mapping[0])).toEqual(last);
    yield* monitor.clear;
    expect((yield* monitor.snapshot).snapshot.motors.size).toBe(0);
  })));
  expect(link.send).not.toHaveBeenCalled();
});
