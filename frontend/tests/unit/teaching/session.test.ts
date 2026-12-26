import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import {TestClock} from 'effect/testing';
import {expect, test, vi} from 'vitest';
import {WorkspaceTransport} from '@/core/http';
import {run} from '@/core/tasks';
import {fk} from '@/teaching/arm-se3';
import {axes} from '@/teaching/feedback';
import type {ActiveRun} from '@/teaching/motion';
import {initialTeaching, openTeaching} from '@/teaching/session';

const start = [[0,1.1,1.35,-.2], [0,.83,1.14,-.14]];
const joints = Object.fromEntries(['left','right'].flatMap((name, side) =>
  axes.map((axis, index) => ['arm_' + name + '_' + axis, start[side][index]])));

function fixture(attached = false) {
  const active: ActiveRun = {current:null};
  const ready = Deferred.makeUnsafe<void>(), ended = Deferred.makeUnsafe<void>();
  let now = 1000, state = initialTeaching, started = false;
  const simulation = vi.fn(async () => Response.json({...joints, both_attached:attached}));
  const host = {
    robot:'heavy', enabled:true, run:active, simulation, now:() => now,
    publish(next: typeof initialTeaching) {
      state = next;
      if (state.sample) Deferred.doneUnsafe(ready, Effect.void);
      if (state.running) started = true;
      if (started && !state.running) Deferred.doneUnsafe(ended, Effect.void);
    },
  };
  const send = vi.fn(async () => Response.json({}));
  const execute = <A, E>(effect: Effect.Effect<A, E, Scope.Scope | WorkspaceTransport>) =>
    run(effect.pipe(Effect.scoped, Effect.provideService(WorkspaceTransport, {send}), Effect.provide(TestClock.layer())));
  return {
    active, host, send, execute, state:() => state, at:(time: number) => { now = time; },
    ready:Deferred.await(ready), ended:Deferred.await(ended),
  };
}

test('planning is passive, and a fresh observation plus an explicit completed unlock are required for execution', async () => {
  const {execute, host, state, active, ready, at, send} = fixture();
  await execute(Effect.gen(function*() {
    const session = yield* openTeaching(host);
    session.inputs(0, 1, true);
    yield* ready;
    session.adjust(2, 25);
    session.execute(false, () => 1);
    expect(active.current).toBeNull();
    yield* TestClock.adjust(75);
    expect(state().preview?.hit).toBe('');
    expect(active.current).toBeNull();
    session.execute(false, () => 0);
    expect(state().status).toBe('请先发送解锁手势');
    session.execute(false, () => 1050);
    expect(state().status).toBe('请等待解锁手势完成');
    session.execute(true, () => 1);
    expect(active.current).toBeNull();
    at(1241);
    session.execute(false, () => 1);
    expect(state().status).toBe('等待最新反馈');
    expect(active.current).toBeNull();
  }));
  expect(send).not.toHaveBeenCalled();
});

test('lost feedback terminates an active trajectory and invalidates its preview', async () => {
  const {execute, host, state, active, ready, ended} = fixture();
  await execute(Effect.gen(function*() {
    const session = yield* openTeaching(host);
    session.inputs(0, 1, true);
    yield* ready;
    session.adjust(2, 25);
    yield* TestClock.adjust(75);
    session.execute(false, () => 1);
    expect(state().running).toBe(true);
    session.updateSim('/acceleration', 1.2);
    expect(active.current?.settings.acceleration).toBe(1.2);
    host.simulation.mockResolvedValueOnce(Response.json({}));
    yield* TestClock.adjust(80);
    yield* ended;
    expect(state()).toMatchObject({running:false, sample:null, preview:null, status:'反馈中断，已停止'});
    expect(active.current).toBeNull();
  }));
});

test('a paired target is retired atomically when either attachment disappears', async () => {
  const {execute, host, state, active, ready, ended} = fixture(true);
  await execute(Effect.gen(function*() {
    const session = yield* openTeaching(host);
    session.inputs(0, 1, true);
    yield* ready;
    const target = fk(start[0]);
    target.p.z += .035;
    session.move(target);
    yield* TestClock.adjust(75);
    expect(state().pairPreview).not.toBeNull();
    session.execute(false, () => 1);
    expect(active.current?.pair).toBeDefined();
    host.simulation.mockResolvedValueOnce(Response.json({...joints, both_attached:false}));
    yield* TestClock.adjust(80);
    yield* ended;
    expect(state()).toMatchObject({running:false, lock:null, plan:null, pairPreview:null, status:'双吸附解除，已停止联动'});
    expect(active.current).toBeNull();
  }));
});

test('closing a source clears its run and a retained command cannot reactivate the old target', async () => {
  const {execute, host, active, ready} = fixture();
  const previous = await execute(Effect.gen(function*() {
    const session = yield* openTeaching(host);
    session.inputs(0, 1, true);
    yield* ready;
    session.adjust(2, 25);
    yield* TestClock.adjust(75);
    session.execute(false, () => 1);
    expect(active.current).not.toBeNull();
    return session;
  }));
  expect(active.current).toBeNull();
  previous.execute(false, () => 1);
  expect(active.current).toBeNull();
});
