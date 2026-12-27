import {afterEach, expect, test, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import EditorContextMenu, {EditorMenuButton} from '@/projects/EditorContextMenu';
import {menuDevice} from '../../fixtures/menu';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const item = (name: string) => screen.getByRole('menuitem', {name});
const nested = (action = vi.fn()) => [
  {id:'inspect', label:'属性'},
  {id:'tools', label:'监测此实例', children:[
    {id:'motor', label:'电机监测'},
    {id:'bus', label:'CAN 监视', children:[{id:'record', label:'记录', action}]},
  ]},
];

test('desktop hover keeps parent columns and closes before invoking a nested command', () => {
  menuDevice(1280);
  const action = vi.fn(), close = vi.fn();
  render(<EditorContextMenu label="层级" position={{left:20, top:20}} onClose={close} entries={nested(action)}/>);
  fireEvent.mouseEnter(item('监测此实例'));
  fireEvent.mouseEnter(item('CAN 监视'));
  expect(screen.getAllByRole('menu')).toHaveLength(3);
  expect(screen.queryByRole('menuitem', {name:'返回'})).toBeNull();
  fireEvent.click(item('记录'));
  expect(action).toHaveBeenCalledOnce();
  expect(close.mock.invocationCallOrder[0]).toBeLessThan(action.mock.invocationCallOrder[0]);
});

test('keyboard opens a submenu, left returns, disabled actions never execute', async () => {
  const action = vi.fn();
  render(<EditorContextMenu label="菜单" position={{left:20, top:20}} onClose={() => {}} entries={[
    {id:'object', label:'物体', children:[{id:'box', label:'箱体', action}, {id:'locked', label:'锁定', disabled:true, action}]},
    {id:'none', label:'无目标', children:[], action},
  ]}/>);
  const parent = screen.getByRole('menuitem', {name:'物体'});
  fireEvent.click(screen.getByRole('menuitem', {name:'无目标'}));
  fireEvent.keyDown(parent, {key:'ArrowRight'});
  const box = await screen.findByRole('menuitem', {name:'箱体'});
  expect(screen.getByRole('menuitem', {name:'锁定'})).toHaveAttribute('aria-disabled','true');
  fireEvent.click(screen.getByRole('menuitem', {name:'锁定'}));
  expect(action).not.toHaveBeenCalled();
  fireEvent.keyDown(box, {key:'ArrowLeft'});
  await waitFor(() => expect(screen.queryByRole('menuitem', {name:'箱体'})).toBeNull());
  expect(parent).toHaveFocus();
});

test('an open submenu follows current handlers and closes if commands disappear', async () => {
  const old = vi.fn(), latest = vi.fn();
  const menu = (action?: () => void) => <EditorMenuButton label="视图" entries={action ? [
    {id:'robot', label:'机器人', children:[{id:'one', label:'一号', action}]},
  ] : []}/>;
  const {rerender} = render(menu(old));
  fireEvent.keyDown(screen.getByRole('button', {name:'视图'}), {key:'ArrowDown'});
  fireEvent.click(await screen.findByRole('menuitem', {name:'机器人'}));
  rerender(menu(latest));
  fireEvent.click(await screen.findByRole('menuitem', {name:'一号'}));
  expect(latest).toHaveBeenCalledOnce();
  expect(old).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  fireEvent.click(screen.getByRole('button', {name:'视图'}));
  rerender(menu());
  expect(screen.queryByRole('button', {name:'视图'})).toBeNull();
  rerender(menu(latest));
  expect(screen.getByRole('button', {name:'视图'})).toHaveAttribute('aria-expanded', 'false');
});

test('compact menus replace the list and return focus to the invoking row', async () => {
  menuDevice(1280, true);
  render(<EditorMenuButton label="调试" entries={[
    {id:'diagnose', label:'运行诊断'},
    {id:'can', label:'电机与 CAN', children:[{id:'bus', label:'CAN 监视'}]},
  ]}/>);
  fireEvent.click(screen.getByRole('button', {name:'调试'}));
  fireEvent.click(await screen.findByRole('menuitem', {name:'电机与 CAN'}));
  expect(screen.getAllByRole('menu')).toHaveLength(1);
  expect(await screen.findByRole('menuitem', {name:'CAN 监视'})).toHaveFocus();
  fireEvent.click(screen.getByRole('menuitem', {name:'返回'}));
  expect(screen.getByRole('menuitem', {name:'电机与 CAN'})).toHaveFocus();
});

test('narrow context menus page in place and restore each invoking row one level at a time', () => {
  menuDevice();
  const close = vi.fn();
  render(<EditorContextMenu label="层级" position={{left:760, top:550}} onClose={close} entries={nested()}/>);
  const list = screen.getByRole('menu');
  const paper = list.parentElement!;
  paper.scrollTop = 120;
  fireEvent.mouseEnter(item('监测此实例'));
  expect(screen.queryByRole('menuitem', {name:'CAN 监视'})).toBeNull();
  fireEvent.click(item('监测此实例'));
  expect(item('电机监测')).toHaveFocus();
  expect(paper.scrollTop).toBe(0);
  fireEvent.keyDown(item('CAN 监视'), {key:'ArrowRight'});
  expect(screen.getByRole('menu')).toBe(list);
  expect(item('记录')).toHaveFocus();
  expect(item('返回')).toHaveTextContent('CAN 监视');
  expect(screen.queryByRole('menuitem', {name:'电机监测'})).toBeNull();
  fireEvent.keyDown(item('记录'), {key:'Escape'});
  expect(item('CAN 监视')).toHaveFocus();
  fireEvent.keyDown(item('CAN 监视'), {key:'ArrowLeft'});
  expect(item('监测此实例')).toHaveFocus();
  expect(paper.scrollTop).toBe(120);
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(item('监测此实例'), {key:'Escape'});
  expect(close).toHaveBeenCalledOnce();
});

test('an unavailable page focuses back and resizing discards the old compact anchors', () => {
  const resize = menuDevice(390);
  render(<EditorContextMenu label="层级" position={{left:20, top:20}} onClose={() => {}} entries={[
    {id:'tools', label:'工具', children:[{id:'off', label:'已停用', disabled:true}]},
  ]}/>);
  fireEvent.click(item('工具'));
  expect(item('返回')).toHaveFocus();
  act(() => resize(1280));
  expect(item('工具')).toHaveFocus();
  expect(screen.queryByRole('menuitem', {name:'返回'})).toBeNull();
  fireEvent.mouseEnter(item('工具'));
  expect(screen.getAllByRole('menu')).toHaveLength(2);
  act(() => resize(800));
  expect(screen.getAllByRole('menu')).toHaveLength(1);
  expect(item('工具')).toHaveFocus();
});
