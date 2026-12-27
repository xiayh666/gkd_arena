import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import SceneTransport from '@/scene/SceneTransport';

afterEach(cleanup);

test('the browser transport keeps play, pause and stop in place through a complete run', () => {
  const start = vi.fn(), togglePause = vi.fn(), stop = vi.fn();
  const {rerender} = render(<SceneTransport browser phase="stopped" restart={false} start={start}/>);
  const group = within(screen.getByRole('group', {name:'运行控制'}));
  const [play, pause, square] = group.getAllByRole('button');
  expect(play).toHaveAccessibleName('启动仿真');
  expect(pause).toHaveAccessibleName('暂停仿真');
  expect(pause).toBeDisabled();
  expect(square).toHaveAccessibleName('停止仿真');
  expect(square).toBeDisabled();
  fireEvent.click(play);
  expect(start).toHaveBeenCalledOnce();

  rerender(<SceneTransport browser phase="starting" restart={false} stop={stop} togglePause={togglePause}/>);
  expect(play).toHaveAttribute('aria-busy','true');
  expect(play).toBeDisabled();
  expect(pause).toBeDisabled();
  expect(square).toHaveAccessibleName('取消启动');
  expect(square).toBeEnabled();
  fireEvent.click(square);
  expect(stop).toHaveBeenCalledOnce();

  const live = {browser:true, phase:'running', restart:false, stop, togglePause};
  rerender(<SceneTransport {...live}/>);
  expect(play).toHaveAttribute('aria-pressed','true');
  expect(play).toBeDisabled();
  expect(pause).toBeEnabled();
  fireEvent.click(pause);
  expect(togglePause).toHaveBeenCalledOnce();

  rerender(<SceneTransport {...live} paused/>);
  expect(play).toHaveAccessibleName('继续仿真');
  expect(play).toBeEnabled();
  expect(pause).toHaveAttribute('aria-pressed','true');
  expect(pause).toBeDisabled();
  expect(square).toHaveAccessibleName('停止仿真');
  expect(square).toBeEnabled();
  fireEvent.click(play);
  expect(togglePause).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenCalledOnce();
  fireEvent.click(square);
  expect(stop).toHaveBeenCalledTimes(2);
  expect(group.getAllByRole('button')).toEqual([play, pause, square]);
});

test('a failed run can be restarted and a missing worker does not expose a false start action', () => {
  const start = vi.fn();
  const {rerender} = render(<SceneTransport browser phase="failed" restart start={start}/>);
  fireEvent.click(screen.getByRole('button', {name:'重新启动仿真'}));
  expect(start).toHaveBeenCalledOnce();
  rerender(<SceneTransport browser phase="stopped" restart={false} unavailable="当前版本未包含浏览器仿真模块"/>);
  const play = screen.getByRole('button', {name:'启动仿真'});
  expect(play).toBeDisabled();
  expect(play).toHaveAttribute('aria-description','当前版本未包含浏览器仿真模块');
});

test('only local browser runs expose pause, and a stopping service cannot accept another request', () => {
  const start = vi.fn(), stop = vi.fn();
  const {rerender} = render(<SceneTransport browser={false} phase="running" restart start={start} stop={stop}/>);
  expect(screen.getAllByRole('button')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', {name:'重新启动场景'}));
  expect(start).toHaveBeenCalledOnce();
  rerender(<SceneTransport browser={false} phase="stopping" restart={false} stop={stop}/>);
  expect(screen.getByRole('button', {name:'正在停止…'})).toHaveAttribute('aria-busy','true');
  for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled();
});
