import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '../../fixtures/render';
import type {SettingsSection} from '@/application/navigation';
import SettingsPage from '@/settings/SettingsPage';

afterEach(() => {cleanup(); vi.unstubAllGlobals();});

function open(storage?:Partial<StorageManager>, workspace = true, section:SettingsSection = 'storage') {
  const navigate = vi.fn();
  const session = {getItem:vi.fn(), setItem:vi.fn()};
  const device = {getItem:(key:string) => key === 'arena.console.log-level.v1' ? 'debug' : null, setItem:vi.fn()};
  vi.stubGlobal('navigator', {storage, userAgent:navigator.userAgent, platform:navigator.platform});
  vi.stubGlobal('sessionStorage', session);
  vi.stubGlobal('localStorage', device);
  render(<SettingsPage workspace={workspace} storage section={section} navigate={navigate}
    resources={<div>资源目录</div>}/>);
  return {session, device, navigate};
}

test('reports real browser estimates without consuming the first download offer, then allows a retry', async () => {
  const persist = vi.fn(async () => false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const persisted = vi.fn(async () => false);
  const {session, navigate} = open({persisted, persist, estimate:async () => ({usage:1024, quota:4096})});
  expect(await screen.findByText('未开启')).toBeVisible();
  expect(screen.getByRole('progressbar',{name:'本站存储用量'})).toHaveAttribute('aria-valuenow','25');
  expect(session.setItem).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'申请持久存储'}));
  fireEvent.click(await screen.findByRole('button',{name:'重新申请'}));
  expect(await screen.findByText('已开启')).toBeVisible();
  expect(screen.queryByRole('button',{name:/申请/})).toBeNull();
  expect(persist).toHaveBeenCalledTimes(2);
  expect(session.setItem).toHaveBeenCalledWith('arena.storage-prompt.seen','1');
  fireEvent.click(screen.getByRole('button',{name:'管理本机资源'}));
  expect(navigate).toHaveBeenCalledWith('/settings/resources?tab=local');
  fireEvent.click(screen.getByRole('button',{name:'刷新存储状态'}));
  expect(await screen.findByText('未开启')).toBeVisible();
});

test('download-only users see storage without simulation controls or a fake grant action', async () => {
  open(undefined, false);
  expect(await screen.findByText('当前浏览器不支持')).toBeVisible();
  expect(screen.queryByRole('button',{name:/申请/})).toBeNull();
  expect(screen.queryByRole('combobox',{name:'日志级别'})).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

test('failed status reads keep explicit requests available', async () => {
  open({
    persisted:async () => {throw Error('blocked');},
    estimate:async () => {throw Error('blocked');},
    persist:async () => true,
  });
  expect(await screen.findByText('状态未知')).toBeVisible();
  expect(screen.getByText('浏览器未提供用量估算')).toBeVisible();
  expect(screen.getByRole('button',{name:'申请持久存储'})).toBeEnabled();
});

test('changes to the console level save immediately', async () => {
  const {device} = open({}, true, 'console');
  const select = screen.getByRole('combobox',{name:'日志级别'});
  expect(select).toHaveTextContent('DEBUG');
  fireEvent.mouseDown(select);
  fireEvent.click(await screen.findByRole('option',{name:/ERROR/}));
  await waitFor(() => expect(select).toHaveTextContent('ERROR'));
  expect(device.setItem).toHaveBeenCalledWith('arena.console.log-level.v1','error');
});

test('search supports keywords, keyboard navigation, clearing and composition', async () => {
  const {navigate} = open({}, true, 'resources');
  const field = screen.getByRole('searchbox', {name:'搜索设置'});
  fireEvent.change(field, {target:{value:' WARN 日志 '}});
  const results = screen.getByRole('region', {name:'搜索结果'});
  expect(results).toHaveTextContent('仿真控制台');
  expect(results).not.toHaveTextContent('资源中心');
  expect(screen.getByText('资源目录')).not.toBeVisible();
  fireEvent.keyDown(field, {key:'Enter', isComposing:true});
  expect(navigate).not.toHaveBeenCalled();
  fireEvent.keyDown(field, {key:'Enter'});
  expect(navigate).toHaveBeenCalledWith('/settings/console');
  expect(field).toHaveValue('');
  fireEvent.change(field, {target:{value:'不存在'}});
  expect(screen.getByText('没有匹配的设置')).toBeVisible();
  fireEvent.keyDown(field, {key:'Escape'});
  expect(field).toHaveValue('');
  expect(screen.getByText('资源目录')).toBeVisible();
  fireEvent.change(field, {target:{value:'缓存'}});
  fireEvent.click(screen.getByRole('button', {name:'清除搜索'}));
  expect(field).toHaveFocus();
  expect(field).toHaveValue('');
});

test('search does not offer inaccessible simulation settings to download-only users', () => {
  const {navigate} = open({}, false, 'resources');
  const field = screen.getByRole('searchbox', {name:'搜索设置'});
  fireEvent.change(field, {target:{value:'日志'}});
  fireEvent.keyDown(field, {key:'Enter'});
  expect(screen.getByText('没有匹配的设置')).toBeVisible();
  expect(navigate).not.toHaveBeenCalled();
  fireEvent.change(field, {target:{value:'缓存'}});
  fireEvent.keyDown(field, {key:'Enter'});
  expect(navigate).toHaveBeenCalledWith('/settings');
});
