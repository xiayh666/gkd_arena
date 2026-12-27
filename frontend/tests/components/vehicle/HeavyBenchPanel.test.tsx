import {afterEach, expect, test, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {Model} from 'flexlayout-react';
import ViewMenu from '@/projects/ViewMenu';
import {defaultLayout, openEditorTab} from '@/projects/editor-layout';
import {DebugMenu} from '@/vehicle/DebugMenu';
import {openDebugTool} from '@/vehicle/tools';
import type {DebugTools} from '@/vehicle/useDebugTools';
import HeavyBenchPanel from '@/vehicle/heavy/HeavyBenchPanel';
import {useHeavyBench, type HeavyBench, type HeavySnapshot} from '@/vehicle/heavy/useHeavyBench';
import {jointStep} from '@/vehicle/heavy/protocol';

vi.mock('@/vehicle/heavy/useHeavyBench', () => ({useHeavyBench:vi.fn()}));
vi.mock('@/vehicle/DebugPanels', () => ({useDebugMonitor:() => ({active:false, snapshot:{total:0}})}));
afterEach(() => {cleanup(); vi.resetAllMocks();});

const device = {id:'nuc', name:'Fixture', host:'fixture.invalid', port:17904, user:'fixture', revision:'rev1'};
const heavy = {id:'heavy:1.0.6', robot:{definition_id:'heavy',version:'1.0.6'}, device};
const another = {id:'heavy:1.0.7', robot:{definition_id:'heavy',version:'1.0.7'},
  device:{...device,id:'other',name:'Other'}};
const infantry = {...heavy,id:'infantry:1',robot:{definition_id:'infantry',version:'1'}};
const configured = [infantry, another, heavy];
const waiting:HeavySnapshot = {
  protocol:'heavy-left-v1', run:'a'.repeat(32), phase:'waiting', message:'',
  limits:[[-100*jointStep,100*jointStep],[0,400*jointStep],[0,500*jointStep],[-200*jointStep,100*jointStep]],
  joints:null, velocities:null, ageMs:null,
};
const active:HeavySnapshot = {...waiting, phase:'active', ageMs:10, joints:[0,200*jointStep,300*jointStep,0],
  velocities:[0,.01,-.03,0]};
const button = (name:string) => screen.getByRole('button',{name});
const setBase = (value:string) => fireEvent.change(screen.getByLabelText('基座目标（度）'),{target:{value}});

function fixture() {
  const layout = Model.fromJson(defaultLayout());
  openDebugTool(layout,'debug-heavy');
  const actions = {check:vi.fn(),claim:vi.fn(),release:vi.fn(),send:vi.fn(() => true)};
  const idle:HeavyBench = {phase:'idle',canCheck:true,canClaim:false,canSend:false,...actions};
  const hook = vi.mocked(useHeavyBench);
  let state:HeavyBench = idle;
  hook.mockImplementation((_,__,enabled) => enabled ? state : idle);
  const panel = (blocked?:string, choices=configured) =>
    <HeavyBenchPanel layout={layout} scope="local" configured={choices} blocked={blocked}/>;
  const view = render(panel());
  const update = (snapshot?:HeavySnapshot, phase:HeavyBench['phase']='leased', blocked?:string) => {
    state = {...idle, phase, snapshot, confirmation:snapshot?.phase === 'reserved'?'b2c3d4':undefined,
      canClaim:phase === 'checked', canSend:phase === 'leased'};
    view.rerender(panel(blocked));
  };
  const select = async () => {
    fireEvent.mouseDown(screen.getByRole('combobox',{name:'Heavy / 车载 NUC'}));
    const option = await screen.findByRole('option',{name:'Heavy 1.0.6 · Fixture'});
    expect(screen.queryByRole('option',{name:/infantry/i})).toBeNull();
    fireEvent.click(option);
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  };
  return {...actions, layout, select, update, hook, replace:() => view.rerender(panel(undefined,
    [another, {...heavy,device:{...device,revision:'rev2'}}]))};
}

test('both menus address one independent dock without instantiating a vehicle channel', async () => {
  const layout = Model.fromJson(defaultLayout());
  const open = vi.fn(() => openDebugTool(layout,'debug-heavy'));
  render(<><DebugMenu v={{open} as unknown as DebugTools}/><ViewMenu layout={layout}/></>);
  fireEvent.click(button('调试'));
  fireEvent.click(await screen.findByRole('menuitem',{name:'车载 NUC'}));
  fireEvent.click(await screen.findByRole('menuitem',{name:'左臂台架'}));
  expect(open).toHaveBeenCalledWith('debug-heavy');
  const tab = layout.getNodeById('debug-heavy');
  expect(tab).toBeDefined();
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  fireEvent.click(button('视图'));
  const entry = await screen.findByRole('menuitem',{name:'左臂台架'});
  expect(entry).toHaveAttribute('aria-description','已打开');
  fireEvent.click(entry);
  expect(layout.getNodeById('debug-heavy')).toBe(tab);
  expect(useHeavyBench).not.toHaveBeenCalled();
});

test('a binding is always explicit and cannot follow an edited device or fall back to a different NUC', async () => {
  const {hook,select,replace,check,send,claim,release} = fixture();
  expect(hook).toHaveBeenLastCalledWith('local',undefined,false);
  expect(button('检查台架')).toBeDisabled();
  setBase('7');
  await select();
  expect(hook).toHaveBeenLastCalledWith('local',device,true);
  expect(screen.getByText('fixture.invalid:17904')).toBeVisible();
  expect(screen.getByLabelText('基座目标（度）')).not.toHaveValue(7);
  expect(button('检查台架')).toBeEnabled();
  replace();
  expect(screen.getByText(/设备或绑定已变更/)).toBeVisible();
  expect(button('检查台架')).toBeDisabled();
  expect(hook).toHaveBeenLastCalledWith('local',undefined,false);
  for (const action of [check,send,claim,release]) expect(action).not.toHaveBeenCalled();
});

test('check, confirmation, live edit, execution and release require separate actions', async () => {
  const {select,update,check,claim,send,release} = fixture();
  await select();
  fireEvent.click(button('检查台架'));
  expect(check).toHaveBeenCalledOnce();
  update(waiting,'checked');
  expect(screen.queryByText('现场核对码')).toBeNull();
  expect(screen.queryByText('B2C3D4')).toBeNull();
  expect(document.body.textContent).not.toContain(waiting.run);
  expect(button('确认申请')).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  expect(fireEvent.keyDown(button('确认申请'),{key:'Enter'})).toBe(false);
  expect(claim).not.toHaveBeenCalled();
  fireEvent.click(button('确认申请'));
  expect(claim).toHaveBeenCalledOnce();
  update(waiting,'claiming');
  expect(screen.queryByText('B2C3D4')).toBeNull();
  update({...waiting,phase:'reserved'});
  expect(screen.getByText('B2C3D4')).toBeVisible();
  expect(screen.getByText(/车载 NUC 台架终端输入核对码/)).toBeVisible();
  setBase('15');
  expect(button('执行目标')).toBeDisabled();
  update(active);
  expect(screen.queryByText('B2C3D4')).toBeNull();
  expect(screen.getByLabelText('基座目标（度）')).toHaveValue(0);
  expect(button('执行目标')).toBeDisabled();
  setBase('5');
  expect(screen.getByLabelText('基座量化目标')).toHaveTextContent('4.91');
  expect(fireEvent.keyDown(button('执行目标'),{key:'Enter',repeat:true})).toBe(false);
  expect(fireEvent.keyUp(button('执行目标'),{key:' '})).toBe(false);
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(button('执行目标'));
  expect(send).toHaveBeenCalledExactlyOnceWith([18*jointStep,200*jointStep,300*jointStep,0]);
  expect(button('执行目标')).toBeDisabled();
  fireEvent.click(button('停止并释放'));
  expect(release).toHaveBeenCalledOnce();
  update({...waiting,phase:'unconfirmed'},'closed');
  expect(screen.getByText(/失能未确认/)).toBeVisible();
  update({...waiting,phase:'disabled'},'closed');
  expect(screen.getByText('四轴已确认失能')).toBeVisible();
});

test('edge feedback remains unmodified, retiring out-of-bounds edits and allowing an explicit retry', async () => {
  const {select,update,send} = fixture();
  await select();
  update({...active,joints:[0,-.01,300*jointStep,0]});
  expect(screen.getByText(/反馈超出规划边界/)).toBeVisible();
  expect(button('执行目标')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('肩目标（度）'),{target:{value:'3'}});
  expect(screen.getByText('-0.57')).toBeVisible();
  expect(button('执行目标')).toBeDisabled();
  update({...active,joints:[0,-.9*jointStep,300*jointStep,0]});
  expect(screen.getByText('-0.25')).toBeVisible();
  expect(screen.getByLabelText('肩目标（度）')).toHaveValue(0);
  expect(button('执行目标')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('肩目标（度）'),{target:{value:'3'}});
  send.mockReturnValueOnce(false);
  fireEvent.click(button('执行目标'));
  expect(send).toHaveBeenCalledOnce();
  expect(button('执行目标')).toBeEnabled();
  fireEvent.click(button('执行目标'));
  expect(send).toHaveBeenCalledTimes(2);
  expect(button('执行目标')).toBeDisabled();
});

test('out-of-range, unreachable, stale and recovery targets are never eligible', async () => {
  const {select,update,send} = fixture();
  await select();
  update(active);
  setBase('45');
  expect(screen.getByText(/基座超出限位/)).toBeVisible();
  expect(button('执行目标')).toBeDisabled();
  fireEvent.click(screen.getByRole('tab',{name:'末端 XYZ'}));
  fireEvent.change(screen.getByLabelText('X目标（毫米）'),{target:{value:'990'}});
  expect(screen.getByText(/目标无法到达/)).toBeVisible();
  expect(button('执行目标')).toBeDisabled();
  update({...active,ageMs:200});
  setBase('5');
  expect(screen.getByText(/反馈已过期/)).toBeVisible();
  expect(button('执行目标')).toBeDisabled();
  update({...active,phase:'recovering'});
  setBase('5');
  expect(button('执行目标')).toBeDisabled();
  update(active);
  expect(button('执行目标')).toBeDisabled();
  expect(send).not.toHaveBeenCalled();
});

test('changing runs, hiding the tab or starting simulation retires the preview and inhibits control', async () => {
  const {layout,hook,select,update,claim,send} = fixture();
  await select();
  update(active);
  setBase('4');
  expect(button('执行目标')).toBeEnabled();
  update({...active,run:'f'.repeat(32)});
  expect(button('执行目标')).toBeDisabled();
  setBase('6');
  act(() => openEditorTab(layout,'viewport'));
  expect(hook).toHaveBeenLastCalledWith('local',device,false);
  expect(button('执行目标')).toBeDisabled();
  expect(screen.getByText(/上次控制已中断/)).toBeVisible();
  act(() => openDebugTool(layout,'debug-heavy'));
  expect(button('执行目标')).toBeDisabled();
  setBase('8');
  update(active,'leased','请先停止仿真，再连接实车台架。');
  expect(hook).toHaveBeenLastCalledWith('local',device,false);
  expect(button('检查台架')).toBeDisabled();
  expect(button('执行目标')).toBeDisabled();
  expect(claim).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
