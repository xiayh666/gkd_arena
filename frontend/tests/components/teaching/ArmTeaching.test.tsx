import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import ArmTeaching from '@/teaching/ArmTeaching';
import {axes} from '@/teaching/feedback';

vi.mock('@/teaching/ArmPoseScene', () => ({default: () => null}));
afterEach(cleanup);

test('a new simulation with the same robot id must plan its own target', async () => {
  const run = {current:null};
  const props = {robot:'heavy', enabled:true, connected:true, side:0, choose:vi.fn(),
    gain:1, run, controls:null, unlockUntil:() => 1};
  const joints = Object.fromEntries(['left','right'].flatMap(side => axes.map((joint, i) =>
    ['arm_' + side + '_' + joint, [0, 1, 1, 0][i]])));
  const first = async () => Response.json(joints);
  const next = async () => Response.json(joints);
  const view = render(<ArmTeaching {...props} response={first}/>);
  await screen.findByText('操控中');
  fireEvent.click(screen.getByRole('button', {name:'关节微调'}));
  const elbow = screen.getByLabelText('肘微调');
  fireEvent.change(elbow, {target:{value:'25'}});
  fireEvent.blur(elbow);
  const execute = screen.getByRole('button', {name:'执行目标'});
  await waitFor(() => expect(execute).toBeEnabled());
  view.rerender(<ArmTeaching {...props} response={next}/>);
  await screen.findByText('操控中');
  expect(screen.getByText('拖动坐标轴或输入目标')).toBeVisible();
  expect(execute).toBeDisabled();
  expect(run.current).toBeNull();
});
