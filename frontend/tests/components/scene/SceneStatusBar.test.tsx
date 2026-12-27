import {afterEach, expect, test, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react';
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
  const status = within(bar);
  expect(status.getByRole('img', {name:/运行电控.*1\/2/})).toHaveTextContent('1/2');
  expect(bar.textContent).toBe('1/2');
  expect(status.getByRole('button', {name:'机器人状态 · 暂无异常'})).toBeInTheDocument();
  expect(status.getAllByRole('button')).toHaveLength(5);
  for (const button of status.getAllByRole('button')) {
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg')).toBeInTheDocument();
  }
  fireEvent.click(screen.getByRole('button', {name:'场景状态：已加载'}));
  fireEvent.click(screen.getByRole('button', {name:'运行状态：运行中'}));
  fireEvent.click(screen.getByRole('button', {name:'物理步进：运行中'}));
  expect(props.onOpenScenes).toHaveBeenCalledOnce();
  expect(props.onNavigate.mock.calls).toEqual([['console'], ['viewport']]);
  rerender(<SceneStatusBar {...props} applied={false}/>);
  expect(status.getByRole('button', {name:'运行状态：未绑定'})).toBeInTheDocument();
  expect(status.queryByRole('img', {name:/运行电控/})).toBeNull();
  rerender(<SceneStatusBar {...props} connected={false}/>);
  expect(status.getByRole('button', {name:'运行状态：离线'})).toBeInTheDocument();
  expect(status.getByRole('button', {name:'物理步进：未知'})).toBeInTheDocument();
  expect(status.queryByRole('img', {name:/运行电控/})).toBeNull();
  rerender(<SceneStatusBar {...props} browser connected={false} applied={false} scenePhase="failed"/>);
  expect(status.getByRole('button', {name:'运行状态：失败'})).toBeInTheDocument();
  expect(status.queryByRole('img', {name:/运行电控/})).toBeNull();
  rerender(<SceneStatusBar {...props} scenePhase="starting"/>);
  expect(status.getByRole('button', {name:'运行状态：启动中'})).toBeInTheDocument();
  expect(status.queryByRole('img', {name:/运行电控/})).toBeNull();
});

test('metrics are keyboard accessible and show their descriptions on hover', async () => {
  render(<SceneStatusBar {...fixture()} local/>);
  const bar = screen.getByLabelText('场景状态栏');
  expect(within(bar).getByRole('button', {name:'离线项目'})).toBeInTheDocument();
  expect(bar).not.toHaveTextContent(/[\u4e00-\u9fff]/);
  const count = within(bar).getByRole('img', {name:/运行电控/});
  expect(count).toHaveAttribute('tabindex', '0');
  fireEvent.mouseOver(count);
  expect(await screen.findByRole('tooltip')).toHaveTextContent('运行电控 / 已配置或手动启动的电控：1/2');
});

test('measures real frames, drops the speed across pauses and clears stale readings on session replacement', () => {
  let now = 100;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const props = {...fixture(), browser:true, connected:false};
  const first = {ms:1000, paused:false, contacts:4, poses:[]};
  const original = view(first);
  const {rerender, unmount} = render(<SceneStatusBar {...props} simulation={original.run}/>);
  const bar = screen.getByLabelText('场景状态栏');
  const status = within(bar);
  expect(status.getByRole('img', {name:'仿真时间：1.0 s'})).toHaveTextContent('1.0 s');
  expect(status.getByRole('img', {name:'接触点：4'})).toHaveTextContent('4');
  expect(status.getByRole('img', {name:/运行电控/})).toHaveTextContent('1/2');
  expect(bar).not.toHaveTextContent(/[\u4e00-\u9fff]/);
  now += 200;
  original.frame({...first, ms:1100});
  expect(status.getByRole('img', {name:'仿真时间：1.0 s'})).toBeInTheDocument();
  now += 300;
  original.frame({...first, ms:1250, contacts:7});
  expect(status.getByRole('img', {name:'仿真时间：1.3 s'})).toHaveTextContent('1.3 s');
  expect(status.getByRole('img', {name:'实际运行倍率：0.50×'})).toHaveTextContent('0.50×');
  expect(status.getByRole('img', {name:'接触点：7'})).toHaveTextContent('7');
  rerender(<SceneStatusBar {...props} physicsRunning={false} simulation={original.run}/>);
  expect(status.getByRole('button', {name:'运行状态：已暂停'})).toBeInTheDocument();
  expect(status.getByRole('button', {name:'物理步进：已暂停'})).toBeInTheDocument();
  expect(bar).not.toHaveTextContent('×');
  now += 2000;
  rerender(<SceneStatusBar {...props} simulation={original.run}/>);
  expect(bar).not.toHaveTextContent('×');
  original.release.mockClear();
  const replacement = view();
  rerender(<SceneStatusBar {...props} simulation={replacement.run}/>);
  expect(original.release).toHaveBeenCalledOnce();
  expect(status.queryByRole('img', {name:/仿真时间|实际运行倍率|接触点/})).toBeNull();
  replacement.frame({...first, ms:0, contacts:0});
  expect(status.getByRole('img', {name:'仿真时间：0.0 s'})).toHaveTextContent('0.0 s');
  expect(status.getByRole('img', {name:'接触点：0'})).toHaveTextContent('0');
  unmount();
  expect(replacement.release).toHaveBeenCalledOnce();
});
