import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '../../fixtures/render';
import SettingsPage from '@/settings/SettingsPage';

afterEach(() => {cleanup(); vi.unstubAllGlobals();});

function open(storage?:Partial<StorageManager>, workspace = true) {
  const openResources = vi.fn();
  const session = {getItem:vi.fn(), setItem:vi.fn()};
  const device = {getItem:(key:string) => key === 'arena.console.log-level.v1' ? 'debug' : null, setItem:vi.fn()};
  vi.stubGlobal('navigator', {storage, userAgent:navigator.userAgent, platform:navigator.platform});
  vi.stubGlobal('sessionStorage', session);
  vi.stubGlobal('localStorage', device);
  render(<SettingsPage workspace={workspace} openResources={openResources}/>);
  return {session, device, openResources};
}

test('reports real browser estimates without consuming the first download offer, then allows a retry', async () => {
  const persist = vi.fn(async () => false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const persisted = vi.fn(async () => false);
  const {session, openResources} = open({persisted, persist, estimate:async () => ({usage:1024, quota:4096})});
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
  expect(openResources).toHaveBeenCalledOnce();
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

test('failed status reads keep explicit requests available and level changes save immediately', async () => {
  const {device} = open({
    persisted:async () => {throw Error('blocked');},
    estimate:async () => {throw Error('blocked');},
    persist:async () => true,
  });
  expect(await screen.findByText('状态未知')).toBeVisible();
  expect(screen.getByText('浏览器未提供用量估算')).toBeVisible();
  expect(screen.getByRole('button',{name:'申请持久存储'})).toBeEnabled();
  const select = screen.getByRole('combobox',{name:'日志级别'});
  expect(select).toHaveTextContent('DEBUG');
  fireEvent.mouseDown(select);
  fireEvent.click(await screen.findByRole('option',{name:/ERROR/}));
  await waitFor(() => expect(select).toHaveTextContent('ERROR'));
  expect(device.setItem).toHaveBeenCalledWith('arena.console.log-level.v1','error');
});
