import * as Effect from 'effect/Effect';
import {afterEach, expect, test, vi} from 'vitest';
import {lifetime} from '@/core/lifetime';
import {run} from '@/core/tasks';
import {missionClient} from '@/navigation/mission';
import {mppiDefaults} from '@/navigation/navigation-tuning';
import type {NavigationResult} from '@/navigation/navigation-view';
import {openTuning, type TuningSession, type TuningState} from '@/navigation/tuning-session';

const current: NavigationResult = {
  available: true, reason: '', runtime_generation: 'project:1',
  snapshot: {
    schema_version: 1, state: 'tracking', generation: [1], source_epoch: 0, resets: 0,
    sequence: 1, time_ns: 1, position_m: null, orientation_xyzw: null,
    grid: null, pointcloud: [], trajectory: [],
    planning: {
      state:'following_route', mission_id:'first', config_revision:2, config:mppiDefaults,
      route:[[0, 0], [2, 0]], command_world:[0, 0, 0], trajectory:[], sample_trajectories:[],
    },
  },
};

test.each([{id:'second', config_revision:3}, {id:'first', config_revision:2}, {id:'first'}, {}])(
  'a stale or malformed planner receipt cannot acknowledge the current edit', async reply => {
    const send = vi.fn(async () => Response.json(reply));
    const submit = missionClient(send, 'robot');
    await expect(run(submit(current, {
      route:[], enabled:true, config:mppiDefaults, expected_mission_id:'first', expected_config_revision:2,
    }))).rejects.toThrow('回执');
    expect(send).toHaveBeenCalledOnce();
  },
);

test('a new localization identity drops the pending debounce without posting to the new mission', async () => {
  const send = vi.fn(async () => Response.json({id:'first', config_revision:3}));
  const save = vi.fn();
  await run(Effect.scoped(Effect.gen(function*() {
    const tuning = yield* openTuning({submit:missionClient(send, 'robot'), read:()=>null, save,
      publish:vi.fn(), error:vi.fn()});
    tuning.observe(current);
    tuning.change('temperature', '0.45');
    tuning.observe({...current, runtime_generation:'project:2'});
    tuning.commit(); // A late blur belongs to the previous localization.
    yield* Effect.sleep(550);
  })));
  expect(save).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});

const dispose: (() => void)[] = [];
afterEach(() => { for (const close of dispose.splice(0)) close(); });

function session() {
  const send = vi.fn(async (_path:string, _init?:RequestInit) => Response.json({id:'first', config_revision:4}));
  const error = vi.fn();
  let tuning!: TuningSession, view!: TuningState;
  dispose.push(lifetime(Effect.gen(function*() {
    tuning = yield* openTuning({submit:missionClient(send, 'robot'), read:()=>null, save:vi.fn(),
      publish:value=>{view=value;}, error});
  })));
  tuning.observe(current);
  const edit = (value:string) => { tuning.change('temperature', value); tuning.commit(); };
  const body = (i:number) => JSON.parse(String(send.mock.calls[i][1]?.body));
  return {send, tuning, edit, body, error, view:()=>view};
}

test('a rejected auto-commit is not sent again on blur', async () => {
  const {send, tuning, error, view} = session();
  send.mockResolvedValueOnce(Response.json({message:'conflict'}, {status:409}));
  tuning.change('temperature', '0.45');
  await vi.waitFor(() => expect(error).toHaveBeenCalledOnce(), {timeout:1500});
  tuning.commit();
  await run(Effect.yieldNow);
  expect(send).toHaveBeenCalledOnce();
  expect(view().state).toBe('应用失败');
});

test.each(['in-flight','before echo'])('restoring a value %s uses the accepted revision', async point => {
  const {send, edit, view, body, tuning} = session();
  let reply!: (value:Response) => void;
  send.mockImplementationOnce(() => new Promise<Response>(resolve => {reply=resolve;}));
  edit('0.45');
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  if (point === 'in-flight') edit('0.3');
  reply(Response.json({id:'first', config_revision:3}));
  if (point === 'before echo') {
    await vi.waitFor(() => expect(view().state).toBe('等待规划器确认'));
    edit('0.3');
  }
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(body(1)).toMatchObject({expected_config_revision:3, config:{temperature:0.3}});
  await vi.waitFor(() => expect(view().busy).toBe(false));
  expect(view().state).toBe('等待规划器确认');
  const snapshot = current.snapshot!;
  tuning.observe({...current, snapshot:{...snapshot, planning:{...snapshot.planning!, config_revision:4}}});
  expect(view().state).toBe('已生效');
});

test('a late receipt recognizes the planner echo already on screen', async () => {
  const {send, edit, tuning, view} = session();
  let reply!: (value:Response) => void;
  send.mockImplementationOnce(() => new Promise<Response>(resolve => {reply=resolve;}));
  edit('0.45');
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  const snapshot = current.snapshot!;
  tuning.observe({...current, snapshot:{...snapshot, planning:{...snapshot.planning!,
    config_revision:3, config:{...mppiDefaults, temperature:0.45}}}});
  reply(Response.json({id:'first', config_revision:3}));
  await vi.waitFor(() => expect(view().state).toBe('已生效'));
  expect(send).toHaveBeenCalledOnce();
});

test('switching missions retires a pending write before admitting edits for the new mission', async () => {
  const {send, tuning, edit, body, error, view} = session();
  let reply!: (value:Response) => void;
  send.mockImplementationOnce(() => new Promise<Response>(resolve => {reply=resolve;}))
    .mockResolvedValueOnce(Response.json({id:'next', config_revision:1}));
  edit('0.45');
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  tuning.change('temperature','0.55');
  const snapshot = current.snapshot!;
  tuning.observe({...current, snapshot:{...snapshot, planning:{...snapshot.planning!, mission_id:'next', config_revision:0}}});
  tuning.commit();
  await vi.waitFor(() => expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true));
  expect(send).toHaveBeenCalledOnce();
  edit('0.65');
  await vi.waitFor(() => expect(view().state).toBe('等待规划器确认'));
  expect(body(1)).toMatchObject({expected_mission_id:'next', expected_config_revision:0, config:{temperature:0.65}});
  reply(Response.json({message:'old failure'}, {status:409}));
  await run(Effect.yieldNow);
  expect(error).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(2);
  expect(view().state).toBe('等待规划器确认');
});

test('an explicit release acknowledgement is only valid for a stop', async () => {
  const submit = missionClient(async () => Response.json({enabled:false}), 'robot');
  const command = {route:[], config:mppiDefaults};
  await expect(run(submit(current, {...command, enabled:false}))).resolves.toEqual({enabled:false});
  await expect(run(submit(current, {...command, enabled:true}))).rejects.toThrow('回执');
});
