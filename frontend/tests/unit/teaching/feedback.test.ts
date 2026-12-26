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
