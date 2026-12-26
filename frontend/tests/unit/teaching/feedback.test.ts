import {expect, test, vi} from 'vitest';
import {run} from '@/core/tasks';
import {armFeedback, axes, teachingFeedback} from '@/teaching/feedback';

const arm = (side:string) => Object.fromEntries(axes.map((name, i) => ['arm_' + side + '_' + name, i]));
test('a single-arm view accepts its side while dual-arm teaching requires both arms', async () => {
  const send = vi.fn(async () => Response.json(arm('left')));
  await expect(run(armFeedback(send, 'fixture', 0))).resolves.toEqual([0, 1, 2, 3]);
  await expect(run(teachingFeedback(send, 'fixture', false))).rejects.toThrow('关节反馈不完整');
  expect(send).toHaveBeenCalledWith('/api/v1/robots/fixture/arm-positions', {signal:expect.any(AbortSignal)});
});

test('simulated attachment must be explicitly reported, with no invented velocity', async () => {
  const send = async () => Response.json({...arm('left'), ...arm('right'), both_attached:'false'});
  await expect(run(teachingFeedback(send, 'fixture', false))).resolves.toMatchObject({
    both:false, velocity:null, q:[[0,1,2,3], [0,1,2,3]],
  });
});

test('bench feedback requires four joint values and keeps optional axis measurements intact', async () => {
  const read = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('unexpected bench request'));
  try {
    const joints = [0,1,1,0];
    const state = {joints, velocities:null, speed:.1, maxSpeed:2, acceleration:.4, minAcceleration:.1, maxAcceleration:1.2,
      raw:joints, shifts:joints, axes:axes.map(name => ({name, min_rad:-2, max_rad:2, plan_min_rad:-1, plan_max_rad:1,
        encoder_scale:1, encoder_offset_rad:0}))};
    read.mockResolvedValueOnce(Response.json(state))
      .mockResolvedValueOnce(Response.json({...state, raw:[0]}))
      .mockResolvedValueOnce(Response.json({...state, joints:[0,1,1]}))
      .mockResolvedValueOnce(Response.json({...state, velocities:[0,0,0,0,0]}));
    const simulation = vi.fn();
    const task = teachingFeedback(simulation, 'fixture', true);
    await expect(run(task)).resolves.toMatchObject({measured:state});
    await expect(run(task)).resolves.toMatchObject({measured:undefined});
    await expect(run(task)).rejects.toThrow('台架反馈无效');
    await expect(run(task)).rejects.toThrow('台架反馈无效');
    expect(simulation).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
  }
});
