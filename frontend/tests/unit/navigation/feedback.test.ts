import {test, expect} from 'vitest';
import {run} from '@/core/tasks';
import {navigationFeedback} from '@/navigation/feedback';

const grid = {resolution:0.05, origin:[0,0], width:2, height:1, data:[0,1]};
const state = {available:true, runtime_generation:'g', reason:'',
  snapshot:{state:'tracking', sequence:1, trajectory:[], pointcloud:[], grid}};

test('malformed point clouds and incomplete rasters never reach a view', async () => {
  const read = (snapshot: unknown) =>
    run(navigationFeedback(async () => Response.json({...state, snapshot}), 'a'));
  await expect(read(state.snapshot)).resolves.toEqual(state);
  for (const invalid of [null, {...state.snapshot, pointcloud:[[1,2]]},
    {...state.snapshot, grid:{...grid, data:[1]}}])
    await expect(read(invalid)).rejects.toMatchObject({_tag:'InvalidResponse'});
});

test('the navigation envelope carries the simulated footprint scale even before the first scan', async () => {
  const read = (robot_scale: unknown) => run(navigationFeedback(async () =>
    Response.json({...state, available:false, snapshot:null, robot_scale}), 'robot'));
  await expect(read(2)).resolves.toMatchObject({robot_scale:2});
  for (const invalid of [0, 101, '2', null])
    await expect(read(invalid)).rejects.toMatchObject({_tag:'InvalidResponse'});
});
