import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import EditorContextMenu, {EditorMenuButton} from '@/projects/EditorContextMenu';
import {sceneCreationEntries} from '@/scene/SceneAddMenu';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test('adds a solid in one step and a current robot PROTO in two', async () => {
  const robot = vi.fn(), close = vi.fn(), object = vi.fn();
  const entries = sceneCreationEntries([
    {key:'a', definition_id:'infantry', version:'1', programs:[], variant_name:'sentry'},
    {key:'b', definition_id:'infantry', version:'1', programs:[], variant_name:'old', is_current:false},
  ], false, robot, object);
  render(<EditorContextMenu label="添加" position={{left:20, top:20}} onClose={close} entries={entries}/>);
  expect(screen.getByRole('menuitem', {name:'箱体'})).toBeVisible();
  fireEvent.mouseEnter(screen.getByRole('menuitem', {name:'机器人'}));
  const sentry = await screen.findByRole('menuitem', {name:'infantry · 1 · sentry'});
  expect(screen.queryByRole('menuitem', {name:/old/})).toBeNull();
  fireEvent.click(sentry);
  expect(robot).toHaveBeenCalledWith('a');
  expect(close.mock.invocationCallOrder[0]).toBeLessThan(robot.mock.invocationCallOrder[0]);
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
  const menu = (action?: () => void) => <EditorMenuButton label="添加" entries={action ? [
    {id:'robot', label:'机器人', children:[{id:'one', label:'一号', action}]},
  ] : []}/>;
  const {rerender} = render(menu(old));
  fireEvent.keyDown(screen.getByRole('button', {name:'添加'}), {key:'ArrowDown'});
  fireEvent.click(await screen.findByRole('menuitem', {name:'机器人'}));
  rerender(menu(latest));
  fireEvent.click(await screen.findByRole('menuitem', {name:'一号'}));
  expect(latest).toHaveBeenCalledOnce();
  expect(old).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  fireEvent.click(screen.getByRole('button', {name:'添加'}));
  rerender(menu());
  expect(screen.queryByRole('button', {name:'添加'})).toBeNull();
  rerender(menu(latest));
  expect(screen.getByRole('button', {name:'添加'})).toHaveAttribute('aria-expanded', 'false');
});

test('compact menus replace the list and return focus to the invoking row', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    media:query, matches:query.includes('pointer: coarse'), addEventListener() {}, removeEventListener() {},
  }));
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
