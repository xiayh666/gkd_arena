import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import type {Program, Robot, Status} from '@/api';
import {robotIssues} from '@/robots/robot-issues';
import RobotStatusButton from '@/robots/RobotStatusButton';

afterEach(cleanup);
const program = (phase: string, values: Partial<Program> = {}): Program => ({
  id: 'control', phase, error: null, restart_count: 0, ...values,
});
const robot = (instance_id: string, values: Partial<Robot> = {}): Robot => ({
  instance_id, definition_id: 'test', phase: 'running', failure: null,
  environment_running: true, devices_ready: true, programs: [program('running')], ...values,
});
const scene = (robots: Robot[], phase = 'running'): Status['scene'] => ({
  id: 'test', phase, physics_running: true, competition_enabled: false, robots,
});

test('does not treat optional, recovering or previously stopped programs as robot faults', () => {
  const safe = robot('safe', {phase: 'safe', devices_ready: false, programs: [
    program('stopped', {error: 'previous startup failure'}), program('starting'), program('running', {restart_count: 4}),
    program('exited', {last_exit_code: 0, error: 'program exited: exit status: 0'}),
  ]});
  const previous = robot('previous', {phase: 'stopped', environment_running: false, failure: 'old error'});
  expect(robotIssues(scene([safe]), true)).toEqual([]);
  for (const phase of ['unknown','configured','stopping','stopped'])
    expect(robotIssues(scene([previous], phase), true)).toEqual([]);
  for (const phase of ['starting', 'software_running'])
    expect(robotIssues(scene([robot('sim', {devices_ready: false})], phase), true)).toEqual([]);
  expect(robotIssues(scene([previous]), false)).toEqual([]);
});

test('identifies missing controllers only on their exact bound instance and preserves stronger errors', () => {
  const heavy = robot('heavy-1', {programs:[program('stopped', {id:'heavyctrl', error:'old failure'})]});
  const other = robot('infantry-1', {programs:[]});
  const current = scene([heavy, other]);
  const bindings = [
    {runtime:heavy, programs:['heavyctrl', 'observer']},
    {runtime:other, programs:['roboctrl']},
  ];
  const locate = vi.fn(() => ({label:'查看实例程序', run:vi.fn()}));
  const issues = robotIssues(current, true, locate, bindings);
  expect(issues.map(({key, details}) => [key, details])).toEqual([
    ['sim:heavy-1', ['heavyctrl · 电控未运行']],
    ['sim:infantry-1', ['roboctrl · 电控未上报状态']],
  ]);
  expect(locate).toHaveBeenCalledWith(heavy, true);
  expect(locate).toHaveBeenCalledWith(other, true);
  expect(robotIssues(scene([heavy]), true, undefined, [{runtime:{...heavy}, programs:['heavyctrl']}])).toEqual([]);
  expect(robotIssues(scene([heavy]), true, undefined, [{runtime:heavy, programs:['observer']}])).toEqual([]);
  expect(robotIssues(current, false, undefined, bindings)).toEqual([]);
  for (const phase of ['configured','starting','stopping','stopped'])
    expect(robotIssues(scene([heavy], phase), true, undefined, bindings)).toEqual([]);
  heavy.programs = [program('exited', {id:'heavyctrl', last_exit_code:3})];
  const report = () => robotIssues(scene([heavy]), true, undefined, bindings);
  expect(report()[0].details).toEqual(['heavyctrl · 退出码 3']);
  heavy.programs[0].last_exit_code = 0;
  expect(report()[0].details).toEqual(['heavyctrl · 电控未运行']);
  heavy.programs[0].phase = 'starting';
  expect(report()).toEqual([]);
  heavy.programs[0].phase = 'running';
  expect(report()).toEqual([]);
});

test('shows concrete program, environment and feedback failures only once per affected robot', () => {
  const issues = robotIssues(scene([
    robot('healthy'), robot('link', {devices_ready: false}), robot('environment', {environment_running: false, devices_ready: false}),
    robot('programs', {programs: [program('backoff'), program('exited', {id: 'drive', last_exit_code: 2}),
      program('running', {id: 'navigation', scheduling: {degraded_reason: 'test reason'}})]}),
    robot('failed', {phase: 'failed', failure: 'supervisor stopped', environment_running: false, devices_ready: false}),
  ]), true);
  expect(issues.map(i => i.name)).toEqual(['link','environment','programs','failed']);
  expect(issues.map(i => i.details)).toEqual([
    ['设备反馈中断'], ['运行环境已中断'],
    ['control · 异常退出，等待重启','drive · 退出码 2','navigation · 调度降级 · test reason'],
    ['supervisor stopped'],
  ]);
});

test('counts affected robots, links to the affected object and updates the open popover on recovery', async () => {
  const select = vi.fn();
  const current = scene([
    robot('other'), robot('alpha', {failure: 'critical program stopped', programs: [program('failed', {error: 'bad input'})]}),
    robot('beta', {devices_ready: false}),
  ]);
  const issues = robotIssues(current, true, (r, programs) =>
    programs ? {label: '查看实例程序', run: () => select(r.instance_id)} : undefined);
  const {rerender} = render(<RobotStatusButton issues={issues}/>);
  const button = screen.getByRole('button', {name: '机器人状态 · 2 台异常'});
  expect(button.textContent).toBe('2');
  fireEvent.click(button);
  const dialog = await screen.findByRole('dialog', {name:'机器人异常'});
  expect(within(dialog).getAllByRole('listitem')).toHaveLength(2);
  expect(dialog).not.toHaveTextContent('other');
  expect(dialog).toHaveTextContent('critical program stopped');
  expect(dialog).toHaveTextContent('control · bad input');
  expect(dialog).toHaveTextContent('查看实例程序');
  fireEvent.click(within(dialog).getByRole('button', {name:/alpha/}));
  expect(select).toHaveBeenCalledWith('alpha');
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  fireEvent.click(button);
  rerender(<RobotStatusButton issues={[]}/>);
  expect(button).toHaveAccessibleName('机器人状态 · 暂无异常');
  expect(button.textContent).toBe('');
  expect(screen.getByRole('dialog')).toHaveTextContent('暂无机器人异常');
  expect(screen.queryByText('alpha')).not.toBeInTheDocument();
  rerender(<RobotStatusButton issues={[]} unavailable="连接已断开"/>);
  expect(button).toHaveAccessibleName('机器人状态 · 暂不可用');
  expect(button.textContent).toBe('');
  expect(screen.getByRole('dialog')).toHaveTextContent('连接已断开');
  expect(screen.queryByText('暂无机器人异常')).not.toBeInTheDocument();
});
