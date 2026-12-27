import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {openAgent} from '@/vehicle/agent';
import {jointStep, type BenchMessage, type HeavySnapshot} from '@/vehicle/heavy/protocol';
import {openHeavy, type HeavyHost, type HeavyState} from '@/vehicle/heavy/session';

const runId = '1'.repeat(32), nextRun = '2'.repeat(32);
const lease = 'e'.repeat(64);
const ticket = (id:number) => id.toString(16).padStart(64, '0');
const limit:[number, number] = [-10 * jointStep, 10 * jointStep];
const waiting:HeavySnapshot = {
  protocol:'heavy-left-v1', run:runId, limits:[limit,limit,limit,limit], phase:'waiting',
  joints:null, velocities:null, ageMs:null, message:'',
};
const active:HeavySnapshot = {...waiting, phase:'active', joints:[0,0,0,0], velocities:[0,0,0,0], ageMs:0};
const reserved:HeavySnapshot = {...waiting, phase:'reserved'};

type Session = Effect.Success<ReturnType<typeof openHeavy>>;
const until = (assertion:() => void | Promise<void>) => vi.waitFor(assertion, {interval:1, timeout:1_000});

// All sockets, responses and monotonic deadlines are private in-memory ports.
// No device catalogue, browser credentials, simulation or NUC is involved.
function fixture() {
  const events = new EventTarget(), page = new EventTarget();
  const requests:BenchMessage[] = [];
  const timers = new Set<{at:number; fn:() => void}>();
  let now = 0, visible = true, session: Session;
  let socket: WebSocket;
  const close = vi.fn();
  const open = vi.fn(() => {
    socket = {
      readyState:1, bufferedAmount:0, close,
      send(data:string) {
        const frame = JSON.parse(data);
        if (frame.type === 'bench') requests.push(frame);
      },
    } as unknown as WebSocket;
    return socket;
  });
  function advance(ms:number) {
    now += ms;
    for (const timer of [...timers]) if (timer.at <= now && timers.delete(timer)) timer.fn();
  }
  const run = (work:() => Promise<void>) => Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const link = yield* openAgent({user:'fixture', authorize:Effect.succeed(''), open});
    const host: HeavyHost = {
      link, page, events, now:() => now, foreground:() => visible,
      schedule(fn, ms) {
        const timer = {at:now + ms, fn};
        timers.add(timer);
        return () => { timers.delete(timer); };
      },
    };
    session = yield* openHeavy(host);
    yield* Effect.promise(work);
  })));
  const current = () => Effect.runPromise(session.snapshot);
  const phase = (value:HeavyState['phase'], stage?:HeavySnapshot['phase']) => until(async () => {
    const state = await current();
    expect(state.phase).toBe(value);
    if (stage) expect(state.snapshot?.phase).toBe(stage);
  });
  function receive(input:unknown) {
    socket.onmessage?.call(socket, {data:JSON.stringify(input)} as MessageEvent);
  }
  function reply(snapshot:HeavySnapshot, request = requests.at(-1)!) {
    const {id, request:{action}} = request;
    receive({type:'bench', id, state:'ok', snapshot,
      ...(action === 'release' ? {} : {ticket:ticket(id)}), ...(action === 'claim' ? {lease, confirmation:'b2c3d4'} : {})});
  }
  const last = () => requests.at(-1)!;
  const actions = () => requests.map(m => m.request.action);
  const checked = async (enabled = true) => {
    await Effect.runPromise(session.check);
    await until(() => expect(open).toHaveBeenCalledOnce());
    socket.onopen!.call(socket, new Event('open'));
    receive({type:'ready', version:1, buses:[], shortcuts:[], ...(enabled ? {heavyLeft:true} : {})});
    if (!enabled) return;
    await until(() => expect(actions()).toEqual(['state']));
    reply(waiting);
    await phase('checked');
  };
  const claim = (run = runId) => Effect.runPromise(session.claim(run));
  const admission = async () => {
    await checked();
    await claim();
    await until(() => expect(actions()).toEqual(['state','state']));
    reply(waiting);
    await until(() => expect(actions()).toEqual(['state','state','claim']));
  };
  const reserve = async () => {
    await admission();
    reply(reserved);
    await phase('leased','reserved');
    expect((await current()).confirmation).toBe('b2c3d4');
  };
  const activate = async () => {
    await reserve();
    advance(30);
    expect(last().request).toMatchObject({action:'send', sequence:1, values:[0,0,0,0,0,2,2,0,0,0,0,0,0]});
    reply(active);
    await phase('leased','active');
    expect((await current()).confirmation).toBeUndefined();
  };
  const send = (run = runId, target = [1,-2,3,-4]) => Effect.runPromise(session.send(run, target.map(n => n * jointStep)));
  const release = () => Effect.runPromise(session.release);
  const leave = (event:string) => {
    if (event === 'visibilitychange') {
      visible = false;
      page.dispatchEvent(new Event(event));
    } else events.dispatchEvent(new Event(event));
  };
  return {run, requests, open, close, advance, timers, current, phase, receive, reply, last, actions,
    checked, claim, admission, reserve, activate, send, release, leave};
}

test('mounting does not connect, and an agent without the optional capability never receives a state read', async () => {
  const f = fixture();
  await f.run(async () => {
    await f.claim();
    await f.send();
    expect(f.open).not.toHaveBeenCalled();
    await f.checked(false);
    await f.phase('closed');
    expect(f.requests).toEqual([]);
    expect((await f.current()).error).toContain('未开放');
  });
  expect(f.close).toHaveBeenCalledOnce();
});

test('the fresh check must still identify the same waiting run and the same four limits', async () => {
  for (const snapshot of [{...waiting, run:nextRun}, reserved, {...waiting,
    limits:[[-jointStep,jointStep], limit, limit, limit] as HeavySnapshot['limits']}]) {
    const f = fixture();
    await f.run(async () => {
      await f.checked();
      f.advance(1_000);
      await f.claim(nextRun);
      expect(f.actions()).toEqual(['state']);
      await f.claim();
      await until(() => expect(f.actions()).toEqual(['state','state']));
      f.reply(snapshot);
      await f.phase('closed');
      expect(f.actions()).toEqual(['state','state']);
    });
  }
});

test('one deliberate preview sends once, a pending pulse drops clicks, and release checks stopping once', async () => {
  const f = fixture();
  await f.run(async () => {
    await f.activate();
    expect(f.requests[2].ticket).toBe(ticket(2));
    expect(JSON.stringify(await f.current())).not.toContain(lease);
    expect(JSON.stringify(await f.current())).not.toContain(ticket(4));
    expect(await f.send(nextRun)).toBe(false);
    expect(await f.send(runId, [0,0,0,0])).toBe(false);
    expect(await f.send(runId, [11,0,0,0])).toBe(false);
    expect(f.requests).toHaveLength(4);
    expect(await f.send()).toBe(true);
    expect(await f.send()).toBe(false);
    expect(f.last()).toEqual({type:'bench', id:5, ticket:ticket(4),
      request:{action:'send', lease, sequence:2, values:[1,-2,0,0,3,2,2,0,-4,0,0,0,12]}});
    f.reply(active);
    await until(() => expect(f.timers.size).toBe(1));
    f.advance(30);
    expect(f.last().id).toBe(6);
    const pulse = f.last();
    expect(pulse.request).toMatchObject({sequence:3, values:[0,0,0,0,0,2,2,0,0,0,0,0,0]});
    await f.send();
    await f.release();
    await until(() => expect(f.last().request).toEqual({action:'release',lease}));
    f.reply(active, pulse);
    f.reply({...waiting, phase:'stopping'});
    await f.phase('releasing','stopping');
    f.advance(299);
    expect(f.last().id).toBe(7);
    f.advance(1);
    await until(() => expect(f.last().request).toEqual({action:'state'}));
    f.reply({...waiting, phase:'disabled'});
    await f.phase('closed','disabled');
    expect((await f.current()).error).toBeUndefined();
    f.advance(5_000);
    expect(f.actions()).toEqual(['state','state','claim','send','send','send','release','state']);
  });
  expect(f.timers.size).toBe(0);
  expect(f.close).toHaveBeenCalledOnce();
});

test.each(['blur','pagehide','visibilitychange','unmount'])('%s revokes immediately without automatic resumption', async event => {
  const f = fixture();
  await f.run(async () => {
    await f.activate();
    if (event === 'unmount') return;
    f.leave(event);
    await f.phase('closed');
    expect((await f.current()).error).toContain('未确认');
    await f.send();
    f.advance(1_000);
  });
  expect(f.actions()).toEqual(['state','state','claim','send','release']);
  expect(f.close).toHaveBeenCalledOnce();
  expect(f.timers.size).toBe(0);
});

test('losing focus during admission releases the late claim without starting the loop', async () => {
  const f = fixture();
  await f.run(async () => {
    await f.admission();
    f.leave('blur');
    f.reply(reserved);
    await f.phase('closed');
    f.advance(1_000);
    expect(f.actions()).toEqual(['state','state','claim','release']);
  });
});

test.each(['timeout','feedback','changed','expired','unknown'])('a %s fault cannot permit another pulse or report disabled', async fault => {
  const f = fixture();
  await f.run(async () => {
    await f.reserve();
    f.advance(30);
    if (fault === 'timeout') f.advance(100);
    if (fault === 'feedback') f.reply({...active, joints:null, velocities:null, ageMs:null});
    if (fault === 'changed') f.reply({...active, run:nextRun});
    if (fault === 'expired') f.receive({type:'bench', id:f.last().id, state:'expired'});
    if (fault === 'unknown') f.receive({type:'bench', id:f.last().id, state:'ok', ticket:ticket(4), snapshot:active, extra:1});
    await f.phase('closed');
    await f.send();
    f.advance(1_000);
    const result = await f.current();
    expect(result.snapshot?.phase).not.toBe('disabled');
    expect(result.error).toContain('未确认');
    expect(f.actions().filter(action => action === 'send')).toHaveLength(1);
  });
});

test('recovering blocks targets, and a different run cannot confirm a stop', async () => {
  const f = fixture();
  await f.run(async () => {
    await f.reserve();
    f.advance(30);
    f.reply({...active, phase:'recovering'});
    await f.phase('leased','recovering');
    await f.send();
    expect(f.requests).toHaveLength(4);
    await f.release();
    await until(() => expect(f.last().request.action).toBe('release'));
    f.reply({...waiting, run:nextRun, phase:'disabled'});
    await f.phase('closed');
    expect((await f.current()).snapshot?.phase).not.toBe('disabled');
    expect((await f.current()).error).toContain('未确认');
  });
});
