import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import {expect, test, vi} from 'vitest';
import {initialOperator, openOperator} from '@/control/operator';
import type {remoteSession, RemoteState} from '@/control/remote';
import {WorkspaceTransport} from '@/core/http';
import {Notices, noticesLayer} from '@/core/notices';
import {run} from '@/core/tasks';
import type {ActiveRun} from '@/teaching/motion';

function fixture() {
  const page = new EventTarget(), document = Object.assign(new EventTarget(), {hidden:false});
  const focus = vi.fn(), teaching: ActiveRun = {current:null};
  const workspace = vi.fn(async () => Response.json({}));
  const actions: string[] = [];
  let state = initialOperator, now = 1000;
  const host = {
    robot:'heavy', receiver:'manual', page, document, teaching, focus,
    profile:'dual_arm' as const, enabled:true, yawEnabled:false, toolAvailable:true, magnetsEnabled:true,
    simulation:async (_path: string, init?: RequestInit) => {
      if (init?.body) actions.push(JSON.parse(String(init.body)).action);
      return Response.json({});
    },
    publish:(next: typeof initialOperator) => { state = next; },
    now:() => now,
  };
  const execute = <A, E>(effect: Effect.Effect<A, E, Scope.Scope | WorkspaceTransport | Notices>) =>
    run(effect.pipe(Effect.scoped, Effect.provideService(WorkspaceTransport, {send:workspace}), Effect.provide(noticesLayer)));
  const sessions: {events: Parameters<typeof remoteSession>[1]; remote: RemoteState}[] = [];
  const release = vi.fn();
  const session: typeof remoteSession = (_send, events) => Effect.gen(function*() {
    const remote = {armStart:0, armEnd:0};
    sessions.push({events, remote});
    yield* Effect.addFinalizer(() => Effect.sync(() => { release(); }));
    events.ready(remote);
    yield* Effect.never;
  });
  function sample(time: number) {
    now = time;
    const {events, remote} = sessions.at(-1)!;
    return events.sample(now, remote);
  }
  return {host, execute, state:() => state, session, sessions, release, sample, actions, workspace};
}

test('explicit unlock and dock changes use one operator, with neutral input across every transition', async () => {
  const {execute, host, state, sessions, session, release, sample, workspace} = fixture();
  await execute(Effect.gen(function*() {
    const operator = yield* openOperator(host, session);
    expect(sessions).toHaveLength(0);
    operator.requestUnlock();
    operator.requestUnlock();
    expect(sessions).toHaveLength(1);
    operator.press('w', true);
    expect(sample(1199)[4]).toBe(0);
    expect(sample(1200)[4]).toBe(-660);
    expect(sample(1499)[11]).toBe(1);
    expect(sample(1500)[2]).toBe(0);
    sessions[0].events.gesture('sent');
    operator.inputs(.5, 8);
    operator.press('w', true, 'pointer');
    operator.press('w', true, 'keyboard');
    operator.press('w', false, 'pointer');
    expect(sample(1510)[2]).toBe(330);
    operator.toggleMagnet(1);
    operator.selectSurface(true);
    expect(state().pressed).toEqual([]);
    expect(sample(1530)[2]).toBe(0);
    expect(sample(1530)[9]).toBe(1);
    operator.selectSurface(false);
    operator.requestUnlock();
    expect(sessions).toHaveLength(1);
    expect(sample(1540)[9]).toBe(0);
    expect(release).not.toHaveBeenCalled();
  }));
  expect(release).toHaveBeenCalledOnce();
  expect(workspace).not.toHaveBeenCalled();
});

test('blur and hidden pages revoke the current operator without rearming on stale callbacks', async () => {
  const {execute, host, state, sessions, session, release} = fixture();
  await execute(Effect.gen(function*() {
    const operator = yield* openOperator(host, session);
    operator.requestUnlock();
    const retired = sessions[0];
    host.page.dispatchEvent(new Event('blur'));
    expect(state()).toMatchObject({claiming:false, connected:false, gesture:'idle'});
    expect(release).toHaveBeenCalledOnce();
    operator.requestUnlock();
    retired.events.gesture('sent');
    retired.events.failed();
    expect(state()).toMatchObject({connected:true, gesture:'sending', interrupted:false});
    host.document.hidden = true;
    host.document.dispatchEvent(new Event('visibilitychange'));
    expect(state().connected).toBe(false);
    host.document.hidden = false;
    host.document.dispatchEvent(new Event('visibilitychange'));
    expect(sessions).toHaveLength(2);
  }));
  expect(release).toHaveBeenCalledTimes(2);
});

test('cancelling during a claim releases the late lease on the same transport without sending frames', async () => {
  const {execute, host, state, actions, workspace} = fixture();
  let reply!: (response: Response) => void;
  const simulation = async (_path: string, init?: RequestInit) => {
    const command = JSON.parse(String(init?.body));
    actions.push(command.action);
    if (command.action === 'claim') return new Promise<Response>(resolve => { reply = resolve; });
    return Response.json({});
  };
  await execute(Effect.gen(function*() {
    const operator = yield* openOperator({...host, simulation, magnetsEnabled:false});
    operator.requestUnlock();
    expect(state().claiming).toBe(true);
    host.page.dispatchEvent(new Event('pagehide'));
    expect(state().claiming).toBe(false);
    reply(Response.json({lease:'late'}));
  }));
  expect(actions).toEqual(['claim', 'release']);
  expect(workspace).not.toHaveBeenCalled();
});
