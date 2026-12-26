import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {run} from '@/core/tasks';
import {missionClient} from '@/navigation/mission';
import {mppiDefaults} from '@/navigation/navigation-tuning';
import type {NavigationResult} from '@/navigation/navigation-view';
import {openTuning} from '@/navigation/tuning-session';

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
    yield* Effect.sleep(550);
  })));
  expect(save).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});
