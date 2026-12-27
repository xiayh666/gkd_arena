import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {TestClock} from 'effect/testing';
import {expect, test, vi} from 'vitest';
import {openAgent, type AgentPorts} from '@/vehicle/agent';
import {DebugHost, DebugSession, debugLayer} from '@/vehicle/debug';

function fixture(authorize: AgentPorts['authorize'] = Effect.succeed('')) {
  const events = new EventTarget();
  const sent: string[] = [];
  const channels: WebSocket[] = [];
  let closed = 0;
  const socket = () => channels.at(-1)!;
  const message = (payload: unknown) => {
    const channel = socket();
    channel.onmessage?.call(channel, {data:JSON.stringify(payload)} as MessageEvent);
  };
  const handshake = () => {
    const channel = socket();
    channel.onopen?.call(channel,new Event('open'));
    message({type:'ready', version:1, buses:['can0'], shortcuts:[{id:'job',name:'Fixture'}]});
  };
  const ports: AgentPorts = {
    user:'fixture', authorize,
    open() {
      const ws = {
        send: (data:string) => { sent.push(JSON.parse(data).type); },
        close: () => { closed++; },
        readyState:1, bufferedAmount:0,
      } as unknown as WebSocket;
      channels.push(ws);
      return ws;
    }
  };
  const host = Layer.effect(DebugHost,Effect.map(openAgent(ports),link=>({events,link})));
  const layer = Layer.provide(debugLayer,host);
  const run = (task: Effect.Effect<void, never, DebugSession>) =>
    Effect.runPromise(task.pipe(Effect.provide(layer), Effect.provide(TestClock.layer())));
  return {run, sent, message, events, handshake, channels, socket, closed:() => closed};
}

test('only an explicit connection opens a link, and heartbeat expiry never replays commands',async()=>{
  const f = fixture();
  await f.run(Effect.gen(function*() {
    const session = yield* DebugSession;
    expect(f.channels).toHaveLength(0);
    yield* session.connect;
    yield* session.connect;
    expect(f.channels).toHaveLength(1);
    f.handshake();
    expect((yield* session.snapshot).status.phase).toBe('connected');
    yield* TestClock.adjust(10_000);
    expect(f.sent).toEqual(['login','ping']);
    f.message({type:'connection',state:'pong'});
    yield* TestClock.adjust(60_000);
    expect((yield* session.snapshot).status.phase).toBe('connected');
    yield* TestClock.adjust(10_000);
    expect((yield* session.snapshot).status).toMatchObject({phase:'offline',error:expect.stringContaining('未响应')});
    expect(f.closed()).toBe(1);
    yield* TestClock.adjust(120_000);
    expect(f.channels).toHaveLength(1);
    yield* session.connect;
    f.handshake();
    expect((yield* session.snapshot).status.error).toBeUndefined();
  }));
  expect(f.closed()).toBe(2);
});

test('shortcuts share the selected session and late output cannot cross a page exit',async()=>{
  const f = fixture();
  await f.run(Effect.gen(function*() {
    const session = yield* DebugSession;
    yield* session.connect;
    f.handshake();
    const stale = f.socket().onmessage!;
    yield* session.run('missing');
    yield* session.run('job');
    yield* session.run('job');
    f.message({type:'output',text:'result'});
    expect((yield* session.snapshot).shortcut).toMatchObject({state:'running', output:'result'});
    yield* session.stop;
    yield* session.stop;
    f.message({type:'shortcut',state:'stopped'});
    expect(f.sent).toEqual(['login','shortcut.run','shortcut.stop']);
    expect((yield* session.snapshot).shortcut?.state).toBe('stopped');
    f.events.dispatchEvent(new Event('pagehide'));
    expect((yield* session.snapshot).shortcut).toBeUndefined();
    yield* session.connect;
    f.handshake();
    yield* session.run('job');
    stale.call(f.channels[0],{data:JSON.stringify({type:'output',text:'old'})} as MessageEvent);
    expect((yield* session.snapshot).shortcut?.output).toBe('');
  }));
  expect(f.closed()).toBe(2);
});

test('leaving the owner interrupts an unfinished connection before a socket opens',async()=>{
  const released = vi.fn();
  const f = fixture(Effect.ensuring(Effect.never,Effect.sync(released)));
  await f.run(Effect.gen(function*() {
    const session = yield* DebugSession;
    yield* Effect.forkChild(session.connect,{startImmediately:true});
    expect((yield* session.snapshot).status.phase).toBe('connecting');
  }));
  expect(released).toHaveBeenCalledOnce();
  expect(f.channels).toHaveLength(0);
});

test('an unresponsive handshake, invalid ready frame and refused first write each release their socket',async()=>{
  const f = fixture();
  await f.run(Effect.gen(function*() {
    const session = yield* DebugSession;
    yield* session.connect;
    yield* TestClock.adjust(20_000);
    expect((yield* session.snapshot).status.phase).toBe('offline');
    yield* session.connect;
    f.message({type:'ready', version:1, buses:['unknown'], shortcuts:[]});
    expect((yield* session.snapshot).status.error).toContain('数据格式');
    yield* session.connect;
    const channel = f.socket();
    channel.send = () => { throw Error('already closed'); };
    channel.onopen?.call(channel,new Event('open'));
    expect((yield* session.snapshot).status.phase).toBe('offline');
  }));
  expect(f.closed()).toBe(3);
});

test('an open WSS channel is not an SSH session until the Agent acknowledges login',async()=>{
  const f=fixture();
  await f.run(Effect.gen(function*(){
    const session=yield* DebugSession;
    yield* session.connect;
    const first=f.socket();
    first.onerror!.call(first,new Event('error'));
    expect((yield* session.snapshot).status).toMatchObject({phase:'offline',error:expect.stringContaining('WSS')});
    expect(f.sent).toEqual([]);
    yield* session.connect;
    const second=f.socket();
    second.onopen!.call(second,new Event('open'));
    expect((yield* session.snapshot).status.phase).toBe('connecting');
    f.message({type:'connection',state:'denied'});
    expect((yield* session.snapshot).status).toMatchObject({phase:'offline',error:expect.stringContaining('SSH 登录失败')});
    expect(f.sent).toEqual(['login']);
    yield* session.connect;
    f.handshake();
    expect((yield* session.snapshot).status.phase).toBe('connected');
  }));
});

test('a quick CAN restart waits for the previous stop and never inherits its frames', async()=>{
  const f = fixture();
  await f.run(Effect.gen(function*() {
    const session = yield* DebugSession;
    yield* session.connect;
    f.handshake();
    const {link} = yield* session.snapshot;
    const seen:string[]=[];
    link.listen(e=>seen.push(e.type));
    const start=()=>link.send({type:'can.start',buses:['can0']});
    const stop=()=>link.send({type:'can.stop'});
    start();
    f.message({type:'can',state:'connected'});
    stop(); start();
    f.message({type:'frames'});
    expect(f.sent).toEqual(['login','can.start','can.stop']);
    f.message({type:'can',state:'stopped'});
    expect(f.sent.at(-1)).toBe('can.start');
    f.message({type:'can',state:'connected'});
    expect(seen).toEqual(['can','can']);
    stop(); start(); stop();
    f.message({type:'can',state:'stopped'});
    expect(f.sent).toEqual(['login','can.start','can.stop','can.start','can.stop']);
    start(); stop(); start();
    yield* session.disconnect;
    yield* session.connect;
    f.handshake();
    expect(start()).toBe(true);
    expect(f.sent.slice(-2)).toEqual(['login','can.start']);
  }));
});
