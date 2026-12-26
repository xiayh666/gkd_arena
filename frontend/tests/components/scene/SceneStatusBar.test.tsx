import {afterEach, expect, test, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import type {Robot} from '@/api';
import type {LiveView, SimulationFrame} from '@/simulation/runtime';
import SceneStatusBar from '@/scene/SceneStatusBar';
import RobotStatusButton from '@/robots/RobotStatusButton';

afterEach(() => {cleanup(); vi.restoreAllMocks();});

function fixture() {
  const controller = (instance_id:string, phase:string): Robot => ({
    instance_id, definition_id:'heavy', phase:'running', environment_running:true, devices_ready:true,
    programs:[{id:'heavyctrl', phase, error:null, restart_count:0}],
  });
  return {
    applied:true, connected:true, dirty:false, working:false, scenePhase:'running', physicsRunning:true,
    robotStatus:<RobotStatusButton issues={[]}/>, onNavigate:vi.fn(), onOpenScenes:vi.fn(),
    robots:[
      {programs:['heavyctrl','observer'], runtime:controller('heavy-1', 'running')},
      {programs:['heavyctrl'], runtime:controller('heavy-2', 'stopped')},
      {programs:[], runtime:controller('disabled', 'stopped')},
      {programs:['heavyctrl']},
    ],
  };
}

function view(initial?:SimulationFrame) {
  let emit: ((frame:SimulationFrame) => void) | undefined;
  const release = vi.fn(() => {emit = undefined;});
  const run:LiveView = {subscribe: fn => {emit = fn; if (initial) fn(initial); return release;}};
  return {run, release, frame: (value:SimulationFrame) => act(() => {emit?.(value);})};
}

test('shows live controller counts only for this scene and keeps status navigation available', () => {
  const props = fixture();
  const {rerender} = render(<SceneStatusBar {...props}/>);
  const bar = screen.getByLabelText('场景状态栏');
  expect(bar).toHaveTextContent('电控 1/2');
  expect(bar).toHaveTextContent('物理 运行中');
  expect(bar).toHaveTextContent('暂无异常');
  fireEvent.click(screen.getByRole('button', {name:'场景状态：已加载'}));
  fireEvent.click(screen.getByRole('button', {name:'运行状态：运行中'}));
  fireEvent.click(screen.getByRole('button', {name:'物理步进：运行中'}));
  expect(props.onOpenScenes).toHaveBeenCalledOnce();
  expect(props.onNavigate.mock.calls).toEqual([['console'], ['viewport']]);
  rerender(<SceneStatusBar {...props} applied={false}/>);
  expect(bar).toHaveTextContent('未绑定');
  expect(bar).not.toHaveTextContent(/运行中|电控/);
  rerender(<SceneStatusBar {...props} connected={false}/>);
  expect(bar).toHaveTextContent('离线');
  expect(bar).toHaveTextContent('物理 未知');
  expect(bar).not.toHaveTextContent(/运行中|电控/);
  rerender(<SceneStatusBar {...props} browser connected={false} applied={false} scenePhase="failed"/>);
  expect(bar).toHaveTextContent('失败');
  expect(bar).not.toHaveTextContent(/运行中|电控/);
  rerender(<SceneStatusBar {...props} scenePhase="starting"/>);
  expect(bar).toHaveTextContent('启动中');
  expect(bar).not.toHaveTextContent(/运行中|电控/);
});

test('measures real frames, drops the speed across pauses and clears stale readings on session replacement', () => {
  let now = 100;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const props = {...fixture(), browser:true, connected:false};
  const first = {ms:1000, paused:false, contacts:4, poses:[]};
  const original = view(first);
  const {rerender, unmount} = render(<SceneStatusBar {...props} simulation={original.run}/>);
  const bar = screen.getByLabelText('场景状态栏');
  expect(bar).toHaveTextContent('仿真 1.0 s · 接触点 4');
  expect(bar).toHaveTextContent('电控 1/2');
  now += 200;
  original.frame({...first, ms:1100});
  expect(bar).toHaveTextContent('仿真 1.0 s');
  now += 300;
  original.frame({...first, ms:1250, contacts:7});
  expect(bar).toHaveTextContent('仿真 1.3 s · 0.50× · 接触点 7');
  rerender(<SceneStatusBar {...props} physicsRunning={false} simulation={original.run}/>);
  expect(bar).toHaveTextContent('已暂停');
  expect(bar).not.toHaveTextContent('×');
  now += 2000;
  rerender(<SceneStatusBar {...props} simulation={original.run}/>);
  expect(bar).not.toHaveTextContent('×');
  original.release.mockClear();
  const replacement = view();
  rerender(<SceneStatusBar {...props} simulation={replacement.run}/>);
  expect(original.release).toHaveBeenCalledOnce();
  expect(bar).not.toHaveTextContent(/接触点|×/);
  replacement.frame({...first, ms:0, contacts:0});
  expect(bar).toHaveTextContent('仿真 0.0 s · 接触点 0');
  unmount();
  expect(replacement.release).toHaveBeenCalledOnce();
});
