import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import {TestClock} from 'effect/testing';
import {expect, test, vi} from 'vitest';
import {WorkspaceTransport} from '@/core/http';
import {Notices, noticesLayer} from '@/core/notices';
import {StorageAccess} from '@/core/storage';
import {run} from '@/core/tasks';
import {mppiDefaults} from '@/navigation/navigation-tuning';
import type {NavigationResult} from '@/navigation/navigation-view';
import {Planner, plannerLayer} from '@/navigation/planner';
import type {Point} from '@/navigation/routes';
import type {SimResponse} from '@/simulation/runtime';

const route: Point[] = [[0,0],[2,0]];
const current: NavigationResult = {
  available:true, reason:'', runtime_generation:'project:1',
  snapshot:{
    schema_version:1, state:'tracking', generation:[1], source_epoch:0, resets:0, sequence:1, time_ns:1,
    position_m:null, orientation_xyzw:null, grid:null, pointcloud:[], trajectory:[],
    support_grid:{resolution:1, origin:[0,0], width:1, height:1, data:[1]},
    planning:{state:'following_route', mission_id:'first', config_revision:2, config:mppiDefaults, route,
      command_world:[0,0,0], trajectory:[], sample_trajectories:[]},
  },
};

function fixture(simulation?: SimResponse) {
  const storage = {getItem:vi.fn((_key:string):string|null => null), setItem:vi.fn(), removeItem:vi.fn()};
  const send = vi.fn(async (_path:string, _init?:RequestInit) => Response.json({id:'next'}));
  const platform = Layer.mergeAll(
    Layer.succeed(StorageAccess, {device:() => storage, tab:() => storage}),
    Layer.succeed(WorkspaceTransport, {send}),
    noticesLayer,
  );
  const app = plannerLayer({robot:'sentry', storageKey:'account:robot', simulation}).pipe(Layer.provideMerge(platform));
  const execute = <A, E>(effect: Effect.Effect<A, E, Planner | Notices>) =>
    run(effect.pipe(Effect.provide(app), Effect.provide(TestClock.layer())));
  return {execute, storage, send};
}

test('the planner validates each start, even without a view, and always admits an explicit stop', async () => {
  const {execute, send} = fixture();
  await execute(Effect.gen(function*() {
    const app = yield* Planner;
    const start = app.command(true, route, 'mppi');
    expect(yield* Effect.flip(start)).toMatchObject({reason:'session'});
    yield* app.observe(current, true);
    expect(yield* Effect.flip(start)).toMatchObject({reason:'route'});
    yield* app.observe({...current, snapshot:{...current.snapshot!, support_grid:null}}, false);
    expect(yield* Effect.flip(start)).toMatchObject({reason:'route'});
    yield* app.observe(current, false);
    expect(yield* Effect.flip(app.command(true, [[0,0]], 'mppi'))).toMatchObject({reason:'route'});
    yield* app.change('temperature', '');
    expect(yield* Effect.flip(start)).toMatchObject({reason:'parameters'});
    expect(send).not.toHaveBeenCalled();
    expect(yield* app.command(false, [], 'mppi')).toBe(true);
    expect(yield* app.snapshot).toMatchObject({busy:false, accepted:false});
  }));
  expect(send).toHaveBeenCalledOnce();
  const body = JSON.parse(String(send.mock.calls[0][1]?.body));
  expect(body).toMatchObject({enabled:false, route:[], config:mppiDefaults});
  expect(body).not.toHaveProperty('controller');
});

test('replacement localization aborts the outstanding request and releases the command slot', async () => {
  const issued = Deferred.makeUnsafe<void>();
  const simulation = vi.fn(async (_path:string, _init?:RequestInit) => Response.json({id:'second'}))
    .mockImplementationOnce(() => {
      Deferred.doneUnsafe(issued, Effect.void);
      return new Promise<Response>(() => {});
    });
  const {execute, send} = fixture(simulation);
  await execute(Effect.gen(function*() {
    const app = yield* Planner;
    yield* app.observe(current, false);
    const first = yield* Effect.forkChild(app.command(true, route, 'astar'));
    yield* Deferred.await(issued);
    expect((yield* app.snapshot).busy).toBe(true);
    expect(yield* app.command(true, route, 'astar')).toBe(false);
    yield* app.observe({...current, snapshot:{...current.snapshot!, sequence:2}}, false);
    expect(simulation.mock.calls[0][1]?.signal?.aborted).toBe(false);
    yield* app.observe({...current, snapshot:{...current.snapshot!, resets:1}}, false);
    expect(yield* Fiber.join(first)).toBe(false);
    expect(simulation.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(yield* app.snapshot).toMatchObject({busy:false, accepted:false});
    expect(yield* app.command(true, route, 'astar')).toBe(true);
    expect(yield* app.snapshot).toMatchObject({busy:false, accepted:true});
  }));
  expect(simulation).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(simulation.mock.calls[1][1]?.body))).toMatchObject({controller:'astar', resets:1});
  expect(send).not.toHaveBeenCalled();
});

test('stopping revokes pending edits, including while feedback still echoes the retired mission', async () => {
  const {execute, send, storage} = fixture();
  await execute(Effect.gen(function*() {
    const app = yield* Planner;
    yield* app.observe(current, false);
    yield* app.change('temperature', '0.45');
    yield* app.command(false, route, 'mppi');
    yield* app.observe(current, false);
    yield* app.change('temperature', '0.5');
    yield* TestClock.adjust(501);
    yield* app.commit;
    expect((yield* app.snapshot).tuning.state).toBe('下次导航使用');
  }));
  expect(storage.setItem).toHaveBeenCalledWith('account:robot', expect.stringContaining('"temperature":0.5'));
  expect(send).toHaveBeenCalledOnce();
  expect(JSON.parse(String(send.mock.calls[0][1]?.body)).enabled).toBe(false);
});

test('storage failure is visible through shared notices and cannot dispatch a parameter write', async () => {
  const {execute, storage, send} = fixture();
  storage.setItem.mockImplementation(() => { throw Error('quota'); });
  await execute(Effect.gen(function*() {
    const app = yield* Planner;
    const notices = yield* Notices;
    yield* app.observe(current, false);
    yield* app.change('temperature', '0.45');
    yield* TestClock.adjust(501);
    expect((yield* app.snapshot).tuning.state).toBe('保存失败');
    expect(yield* notices.snapshot).toMatchObject([{message:'浏览器无法保存导航参数', severity:'error'}]);
  }));
  expect(send).not.toHaveBeenCalled();
});

test('a scaled instance inherits safe preferences and isolates edits from other sizes', async () => {
  const {execute, send, storage} = fixture();
  const local = new Map([['account:robot', JSON.stringify({...mppiDefaults, max_speed:.6, radius:.17})]]);
  storage.getItem.mockImplementation(key => local.get(key) ?? null);
  storage.setItem.mockImplementation((key:string, text:string) => { local.set(key, text); });
  const idle = {...current, snapshot:{...current.snapshot!, planning:null}};
  await execute(Effect.gen(function*() {
    const app = yield* Planner;
    yield* app.observe({...idle, robot_scale:3}, false);
    yield* Effect.yieldNow;
    expect((yield* app.snapshot).tuning.draft).toMatchObject({radius:'1.14', max_speed:'0.6', corridor:'2.3'});
    expect(storage.setItem).not.toHaveBeenCalled();
    yield* app.change('radius', '1.1');
    yield* app.commit;
    expect(yield* Effect.flip(app.command(true, route, 'mppi'))).toMatchObject({reason:'parameters'});
    expect(storage.setItem).not.toHaveBeenCalled();
    yield* app.reset;
    yield* app.change('max_speed', '0.75');
    yield* app.commit;
    yield* app.observe(null, false);
    yield* app.observe({...idle, robot_scale:3}, false);
    expect(yield* app.command(true, route, 'mppi')).toBe(true);
    yield* app.observe(idle, false);
    yield* Effect.yieldNow;
    expect((yield* app.snapshot).tuning.draft).toMatchObject({radius:'0.17', max_speed:'0.6'});
    yield* app.observe({...idle, robot_scale:3}, false);
    yield* Effect.yieldNow;
    expect((yield* app.snapshot).tuning.draft).toMatchObject({radius:'1.14', max_speed:'0.75'});
  }));
  expect(send).toHaveBeenCalledOnce();
  expect(JSON.parse(String(send.mock.calls[0][1]?.body)).config).toMatchObject({radius:1.14, corridor:2.3, max_speed:.75});
  expect(JSON.parse(local.get('account:robot')!).radius).toBe(.17);
});

test('an oversize robot can cancel via its worker while starts and live updates are blocked', async () => {
  const simulation = vi.fn(async (_path:string, _init?:RequestInit) => Response.json({enabled:false}));
  const {execute, storage} = fixture(simulation);
  await execute(Effect.gen(function*() {
    const app = yield* Planner;
    yield* app.observe({...current, robot_scale:6}, false);
    yield* app.change('radius','2');
    yield* app.commit;
    yield* TestClock.adjust(501);
    expect(yield* Effect.flip(app.command(true, route, 'astar'))).toMatchObject({
      reason:'parameters', message:expect.stringContaining('2 m'),
    });
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(simulation).not.toHaveBeenCalled();
    expect(yield* app.command(false, [], 'astar')).toBe(true);
    expect(yield* app.snapshot).toMatchObject({busy:false, accepted:false});
  }));
  expect(simulation).toHaveBeenCalledOnce();
  expect(JSON.parse(String(simulation.mock.calls[0][1]?.body))).toMatchObject({enabled:false});
});
