import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import type {Robot, Status} from '@/api';
import RunDiagnostics from '@/projects/RunDiagnostics';
import {sceneObjects} from '@/scene/scene-objects';
import {infantryScene} from '../../fixtures/simulation';

afterEach(cleanup);

function fixture() {
  const {editor, catalog} = infantryScene('patrol', ['roboctrl', 'observer']);
  const first:Robot = {
    instance_id:'infantry-1', definition_id:'infantry', phase:'running',
    environment_running:true, devices_ready:true,
    programs:[
      {id:'roboctrl', phase:'running', restart_count:3, error:null},
      {id:'navigation', phase:'backoff', restart_count:12, error:'unavailable /private/example'},
    ],
  };
  const second:Robot = {...first, instance_id:'scout', devices_ready:false, programs:[
    {id:'roboctrl', phase:'exited', restart_count:0, last_exit_code:2, error:'launch arguments'},
  ]};
  editor.draft.robots.push({...editor.draft.robots[0], id:'scout', programs:['roboctrl']});
  const scene:Status['scene'] = {
    id:'patrol', phase:'running', physics_running:true, competition_enabled:false, robots:[second, first],
  };
  const {robots, bound} = sceneObjects({...editor, applied:true, dirty:false, live:scene, catalog});
  return {scene, robots, bound, online:true, browser:true, onClose:vi.fn()};
}

test('shows the current scene, startup selection and per-instance reports in a read-only dialog', () => {
  const props = fixture();
  const {rerender} = render(<RunDiagnostics {...props}/>);
  const dialog = screen.getByRole('dialog', {name:'运行诊断'});
  expect(dialog).toHaveTextContent('patrol');
  expect(dialog).toHaveTextContent('步进中');
  const infantry = screen.getByRole('region', {name:'infantry-1'});
  expect(infantry).toHaveTextContent('运行环境运行中');
  expect(infantry).toHaveTextContent('设备已就绪');
  expect(within(infantry).getByRole('row', {name:/roboctrl 是 运行中 3/})).toBeInTheDocument();
  expect(within(infantry).getByRole('row', {name:/observer 是 内置采集/})).toBeInTheDocument();
  expect(within(infantry).getByRole('row', {name:/navigation 否 等待重试 12/})).toBeInTheDocument();
  expect(infantry).toHaveTextContent('navigation · 异常退出，等待重启');
  const scout = screen.getByRole('region', {name:'scout'});
  expect(scout).toHaveTextContent('设备未就绪');
  expect(scout).toHaveTextContent('设备反馈中断');
  expect(scout).toHaveTextContent('roboctrl · 退出码 2');
  expect(scout).not.toHaveTextContent('navigation');
  expect(dialog).not.toHaveTextContent(/private|launch arguments/);
  rerender(<RunDiagnostics {...props} scene={{...props.scene, physics_running:false}}/>);
  expect(dialog).toHaveTextContent('已暂停');
  expect(dialog).not.toHaveTextContent('步进中');
  expect(within(dialog).getAllByRole('button')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', {name:'关闭'}));
  expect(props.onClose).toHaveBeenCalledOnce();
});

test.each([
  ['离线', 'running', false, true],
  ['未绑定', 'running', true, false],
  ['已停止', 'stopped', true, true],
  ['停止中', 'stopping', true, true],
  ['已配置', 'configured', true, true],
  ['失败', 'failed', true, false],
] as const)('keeps only configuration from a stale snapshot when %s', (label, phase, online, bound) => {
  const props = fixture();
  render(<RunDiagnostics {...props} scene={{...props.scene, phase}} online={online} bound={bound}/>);
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveTextContent(label);
  expect(dialog).toHaveTextContent('roboctrl');
  expect(dialog).toHaveTextContent('observer');
  expect(dialog).not.toHaveTextContent(/步进中|运行中|已就绪|navigation|退出码|设备反馈中断/);
});

test('stopped robots and failed programs cannot expose previous readiness or process output', () => {
  const props = fixture();
  const [scout, infantry] = props.scene.robots;
  scout.phase = 'stopped';
  infantry.phase = 'failed';
  infantry.failure = 'supervisor failure at /local/path';
  infantry.programs[0].phase = 'failed';
  infantry.programs[0].error = 'arguments not valid';
  const {rerender} = render(<RunDiagnostics {...props}/>);
  const scoutInfo = screen.getByRole('region', {name:'scout'});
  const infantryInfo = screen.getByRole('region', {name:'infantry-1'});
  expect(scoutInfo).toHaveTextContent('已停止');
  expect(scoutInfo).not.toHaveTextContent(/运行中|已就绪|退出码/);
  expect(infantryInfo).toHaveTextContent('机器人报告故障');
  expect(infantryInfo).toHaveTextContent('roboctrl · 运行失败');
  expect(infantryInfo).not.toHaveTextContent(/local|arguments|已就绪|运行中/);
  rerender(<RunDiagnostics {...props} scene={{...props.scene, phase:'failed'}}/>);
  expect(infantryInfo).toHaveTextContent('机器人报告故障');
  expect(screen.getByRole('dialog')).not.toHaveTextContent(/步进中|运行中|已就绪/);
});

test('a missing runtime match or an empty scene does not reuse a previous robot', () => {
  const props = fixture();
  const scene = {...props.scene, robots:[]};
  const {rerender} = render(<RunDiagnostics {...props} scene={scene}/>);
  expect(screen.getAllByText('未匹配到当前运行实例。')).toHaveLength(2);
  expect(screen.queryByText('已就绪')).not.toBeInTheDocument();
  rerender(<RunDiagnostics {...props} scene={scene} robots={[]}/>);
  expect(screen.getByText('当前场景没有机器人。')).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});
