import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import {createMemoryRouter, Link, Outlet, RouterProvider} from 'react-router-dom';
import {afterEach, expect, onTestFinished, test, vi} from 'vitest';
import {Navigation} from '@/application/navigation';
import NavigationPrompt from '@/ui/NavigationPrompt';
import {useScoped} from '@/ui/useScoped';
import {useServices} from '@/ui/Application';
import {act, cleanup, fireEvent, render, screen, within} from '../../fixtures/render';

afterEach(cleanup);

const directory = {pathname:'/projects', search:'?tab=recent', hash:'#heavy', key:'directory'};
const editor = {pathname:'/projects/heavy', key:'editor'};
const message = '离开此页面会结束本次仿真，场景将恢复到初始姿态。';

function setup() {
  const stop = vi.fn<() => Effect.Effect<void, Error>>(() => Effect.void);
  function Project() {
    const navigation = useServices().read(Navigation);
    useScoped(() => navigation.guard(() => ({
      title:'停止仿真并离开？', message, confirmLabel:'停止仿真并离开', confirm:Effect.suspend(stop),
    })), [navigation]);
    return <>
      <h1>编辑场景</h1>
      <Link to="/devices?type=nuc#agent" state={{source:'heavy'}}>管理设备</Link>
      <Link to="?panel=remote#operator">遥控器</Link>
    </>;
  }
  const router = createMemoryRouter([{
    element:<><NavigationPrompt/><Outlet/></>,
    children:[
      {path:'/projects', element:<h1>项目列表</h1>},
      {path:'/projects/:id', element:<Project/>},
      {path:'/devices', element:<h1>车载 NUC</h1>},
    ],
  }], {initialEntries:[directory, editor]});
  onTestFinished(() => router.dispose());
  render(<RouterProvider router={router} useTransitions={false}/>);
  const devices = () => fireEvent.click(screen.getByRole('link', {name:'管理设备'}));
  const history = (delta:number) => act(async () => { await router.navigate(delta); });
  return {router, stop, devices, history};
}

async function prompt() {
  const dialog = await screen.findByRole('dialog', {name:'停止仿真并离开？'});
  const actions = within(dialog);
  return {
    dialog,
    cancel:actions.getByRole('button', {name:'取消'}),
    confirm:actions.getByRole('button', {name:'停止仿真并离开'}),
  };
}

test('cancel keeps the original entry and leaves the next transition guarded', async () => {
  const {router, stop, devices} = setup();
  devices();
  const {dialog, cancel} = await prompt();
  expect(dialog).toHaveAccessibleDescription(message);
  expect(cancel).toHaveFocus();
  fireEvent.click(cancel);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(router.state.location).toMatchObject(editor);
  devices();
  fireEvent.keyDown((await prompt()).dialog, {key:'Escape'});
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(router.state.location).toMatchObject(editor);
  expect(stop).not.toHaveBeenCalled();
});

test('the deep link waits for a single successful stop and retains its query, fragment and state', async () => {
  const {router, stop, devices} = setup();
  const stopped = Deferred.makeUnsafe<void>();
  stop.mockReturnValueOnce(Deferred.await(stopped));
  devices();
  const {dialog, cancel, confirm} = await prompt();
  fireEvent.click(confirm);
  expect(cancel).toBeDisabled();
  expect(confirm).toBeDisabled();
  fireEvent.keyDown(dialog, {key:'Escape'});
  expect(dialog).toBeInTheDocument();
  expect(router.state.location).toMatchObject(editor);
  expect(stop).toHaveBeenCalledOnce();
  await act(async () => { Deferred.doneUnsafe(stopped, Effect.void); });
  expect(await screen.findByRole('heading', {name:'车载 NUC'})).toBeVisible();
  expect(router.state.historyAction).toBe('PUSH');
  expect(router.state.location).toMatchObject({
    pathname:'/devices', search:'?type=nuc', hash:'#agent', state:{source:'heavy'},
  });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(stop).toHaveBeenCalledOnce();
});

test('a failed stop reports the error in the dialog and permits retry without leaving the project', async () => {
  const {router, stop, devices} = setup();
  stop.mockReturnValueOnce(Effect.fail(Error('停止失败，请重试。')));
  devices();
  const {dialog, confirm, cancel} = await prompt();
  fireEvent.click(confirm);
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('停止失败，请重试。');
  expect(router.state.location).toMatchObject(editor);
  expect(cancel).toBeEnabled();
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);
  expect(await screen.findByRole('heading', {name:'车载 NUC'})).toBeVisible();
  expect(stop).toHaveBeenCalledTimes(2);
});

test('a new Back request drops a previous error and proceeds as a POP with Forward intact', async () => {
  const {router, stop, devices, history} = setup();
  stop.mockReturnValueOnce(Effect.fail(Error('设备页请求已过期')));
  devices();
  fireEvent.click((await prompt()).confirm);
  await screen.findByRole('alert');
  await history(-1);
  const {dialog, confirm} = await prompt();
  expect(within(dialog).queryByRole('alert')).toBeNull();
  expect(router.state.location).toMatchObject(editor);
  fireEvent.click(confirm);
  expect(await screen.findByRole('heading', {name:'项目列表'})).toBeVisible();
  expect(router.state.historyAction).toBe('POP');
  expect(router.state.location).toMatchObject(directory);
  await history(1);
  expect(router.state.location).toMatchObject(editor);
  expect(stop).toHaveBeenCalledTimes(2);
});

test('a late stop cannot authorize a replacement Back request', async () => {
  const {router, stop, devices, history} = setup();
  const stopped = Deferred.makeUnsafe<void>();
  stop.mockReturnValueOnce(Deferred.await(stopped));
  devices();
  fireEvent.click((await prompt()).confirm);
  expect(stop).toHaveBeenCalledOnce();
  await history(-1);
  const {dialog, cancel} = await prompt();
  expect(cancel).toBeEnabled();
  await act(async () => { Deferred.doneUnsafe(stopped, Effect.void); });
  expect(dialog).toBeInTheDocument();
  fireEvent.click(cancel);
  expect(router.state.location).toMatchObject(editor);
  expect(stop).toHaveBeenCalledOnce();
});

test('changing panels inside the current project needs no stop or confirmation', async () => {
  const {router, stop} = setup();
  fireEvent.click(screen.getByRole('link', {name:'遥控器'}));
  await screen.findByRole('heading', {name:'编辑场景'});
  expect(router.state.location).toMatchObject({pathname:editor.pathname, search:'?panel=remote', hash:'#operator'});
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(stop).not.toHaveBeenCalled();
});
