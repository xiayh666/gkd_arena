import * as Effect from 'effect/Effect';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '../fixtures/render';
import { AccountContext, passwordIssue, type Access, type Account, type Member } from '@/accounts/account';
import {browserSite} from '@/accounts/browserSession';
import {Sessions} from '@/accounts/session';
import { SignIn, Waiting } from '@/accounts/SignIn';
import { Members } from '@/accounts/Members';
import App from '@/App';
import {ResourcePeer} from '@/downloads/peer';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState({}, '', '/');
});

function member(access: Access = 'pending', owner = false): Member {
  return {
    id: owner ? 1 : 2,
    username: owner ? 'xiayh' : '测试成员',
    owner,
    disabled: false,
    revision: 3,
    created: 1700000000,
    lastLogin: 1700000000,
    access,
  };
}

function viewer(access: Access = 'pending', owner = false): Account {
  return {
    user: member(access, owner), pending: owner ? 1 : 0,
    refresh: vi.fn(() => Effect.void), signOut: Effect.void,
  };
}

function reply(data: unknown) {
  return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
}

test('registration checks password confirmation and posts only the two account fields', async () => {
  history.replaceState({}, '', '/register');
  const request = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', request);
  const onSuccess = vi.fn(() => Effect.void);
  const { container } = render(<SignIn onSuccess={onSuccess} />);
  const type = (name: string, value: string) =>
    fireEvent.change(container.querySelector('[name="' + name + '"]')!, { target: { value } });
  const submit = screen.getByRole('button', { name: '注册账号' });
  type('username', '  测试成员 ');
  const password = 'A1234567';
  type('new-password', password);
  type('confirm-password', 'different');
  fireEvent.click(submit);
  expect(screen.getByText('两次密码输入不一致')).toBeVisible();
  expect(request).not.toHaveBeenCalled();
  type('confirm-password', password);
  fireEvent.click(submit);
  await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledWith(
    '/api/account/register',
    expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      headers: expect.objectContaining({ 'X-Arena-Account': '1' }),
      body: JSON.stringify({ username: '测试成员', password }),
    }),
  );
});

test('waiting account can check for a grant, change password and sign out', async () => {
  const loggedOut = vi.fn();
  const account = {...viewer(), signOut: Effect.sync(loggedOut)};
  render(
    <AccountContext.Provider value={account}>
      <Waiting />
    </AccountContext.Provider>,
  );
  expect(screen.queryByRole('navigation', {name:'主导航'})).toBeNull();
  expect(screen.queryByText('资源中心')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '检查权限' }));
  await screen.findByText('仍在等待授权');
  expect(account.refresh).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: '修改密码' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('保存密码')).toBeVisible();
  fireEvent.click(within(dialog).getByText('取消'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: '退出登录' }));
  await waitFor(() => expect(loggedOut).toHaveBeenCalledOnce());
});

test('administrator can grant download access without changing workspace permissions or the owner', async () => {
  const owner = viewer('workspace', true);
  const request = vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === 'PATCH') return new Response(null, { status: 204 });
    return reply({
      counts: { all: 2, pending: 1, disabled: 0, active: 1 },
      pageSize: 20,
      users: [member(), owner.user],
    });
  });
  vi.stubGlobal('fetch', request);
  render(
    <AccountContext.Provider value={owner}>
      <Members />
    </AccountContext.Provider>,
  );
  expect(await screen.findByText('本人')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '授权' }));
  const modal = within(await screen.findByRole('dialog'));
  expect(modal.getByText('保存权限')).toBeDisabled();
  fireEvent.click(modal.getByText('下载资源'));
  fireEvent.click(modal.getByText('保存权限'));
  await waitFor(() => expect(owner.refresh).toHaveBeenCalled());
  expect(request).toHaveBeenCalledWith(
    '/api/account/members/2',
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ access: 'download', disabled: false, revision: 3 }),
    }),
  );
});

const pack = {
  id: 'test',
  name: '测试资源包',
  icon: 'boxes',
  series: 'test',
  category: '场地',
  version: '1.0.0',
  size: 64,
  file_count: 1,
  description: '普通场地',
  files_url: '/api/v1/resources/test/files?revision=1',
  download_url: '/api/v1/resources/test/download?revision=1',
};
const file = {
  name: '外观模型',
  format: 'STL',
  filename: 'field.stl',
  group: '模型',
  size: 64,
  sha256: 'test',
  download_url: '/api/v1/resources/test/files/field.stl?revision=1',
};

function mockResourceLibrary() {
  return vi.spyOn(ResourcePeer.prototype, 'buffer').mockImplementation(async url =>
    new TextEncoder().encode(JSON.stringify({
      revision:'1', items:[url.includes('/files?') ? file : pack],
      facets:{categories:['场地']}, total:1,
    })).buffer,
  );
}

test.each([
  ['/settings', 0], ['/settings/console', 0], ['/settings/resources/?tab=local', 0],
  ['/resources/', 0], ['/users', 0], ['/projects', 1],
] as const)('a workspace session only preconnects on workbench entry (%s)', async (path, attempts) => {
  history.replaceState({}, '', path);
  const configure = vi.spyOn(ResourcePeer.prototype, 'configure');
  const connect = vi.spyOn(ResourcePeer.prototype, 'connect').mockRejectedValue(Error('offline'));
  const user = member('workspace', true);
  const peer = {stun:'', previews:''};
  const site = ManagedRuntime.make(browserSite({user, peer}));
  try {
    await site.runPromise(Sessions);
    await vi.waitFor(() => {
      expect(configure).toHaveBeenCalledWith(user.id, peer);
      expect(connect).toHaveBeenCalledTimes(attempts);
    });
  } finally {
    await site.dispose();
  }
});

test.each(['view', 'download'] as const)(
  '%s can browse the library but only download grants expose save actions',
  async (access) => {
    const request = mockResourceLibrary();
    history.replaceState({}, '', '/users');
    render(
      <AccountContext.Provider value={viewer(access)}>
        <App />
      </AccountContext.Provider>,
    );
    const action = await screen.findByRole('button', { name: /查看文件 测试资源包/ });
    expect(location.pathname).toBe('/settings/resources');
    const main = within(screen.getByRole('navigation', {name:'主导航'}));
    expect(main.getAllByRole('button')).toHaveLength(1);
    expect(main.getByRole('button', {name:'设置'})).toHaveAttribute('aria-current','page');
    const categories = within(screen.getByLabelText('设置分类'));
    expect(categories.getByRole('button',{name:'资源中心'})).toHaveAttribute('aria-current','page');
    expect(categories.queryByRole('button',{name:'仿真控制台'})).toBeNull();
    expect(!!categories.queryByRole('button',{name:'浏览器存储'})).toBe(access === 'download');
    fireEvent.click(action);
    const modal = within(await screen.findByRole('dialog'));
    expect(await modal.findByText('外观模型')).toBeVisible();
    expect(document.querySelectorAll('a[download],a[href^="/api/library/"]')).toHaveLength(0);
    if (access === 'view') {
      expect(modal.queryByRole('button', { name: /^下载/ })).toBeNull();
      expect(screen.queryByText('本机资源')).toBeNull();
    } else {
      expect(modal.getByRole('button', { name: '下载 外观模型' })).toBeVisible();
      expect(modal.getByRole('button', { name: '下载整包 ZIP' })).toBeVisible();
    }
    expect(request.mock.calls.every(([url]) => url.startsWith('/api/library/resources'))).toBe(true);
  },
);

test.each([
  ['view', 'local'], ['download', 'local'], ['workspace', 'library'],
] as const)('a legacy %s link honors tab=%s within the account grant', async (access, tab) => {
  const request = mockResourceLibrary();
  const suffix = '?tab=' + tab + '&target=server#files';
  history.replaceState({}, '', '/resources/' + suffix);
  render(<AccountContext.Provider value={viewer(access)}><App/></AccountContext.Provider>);
  const local = access === 'download';
  await screen.findByRole('button', {name:local ? '重新检查本机资源' : /查看文件 测试资源包/});
  expect(location.pathname + location.search + location.hash).toBe('/settings/resources' + suffix);
  expect(screen.queryByRole('tab',{name:'仿真服务'})).toBeNull();
  if (access === 'view') {
    expect(screen.queryByRole('tablist',{name:'资源位置'})).toBeNull();
    expect(screen.queryByRole('button',{name:'管理本机资源'})).toBeNull();
  } else {
    expect(screen.getByRole('tab',{name:local ? '本机资源' : '资源库'})).toHaveAttribute('aria-selected','true');
  }
  if (local) expect(request).not.toHaveBeenCalled();
});

test.each(['view','download','workspace'] as const)(
  'a direct settings route respects %s access even while the manifest is unavailable',
  async access => {
    history.replaceState({}, '', '/settings');
    render(<AccountContext.Provider value={viewer(access)}><App loading={<p>正在同步清单</p>}/></AccountContext.Provider>);
    const categories = within(await screen.findByLabelText('设置分类'));
    const nav = within(screen.getByRole('navigation',{name:'主导航'}));
    expect(nav.getByRole('button',{name:'设置'})).toHaveAttribute('aria-current','page');
    expect(nav.queryByRole('button',{name:/下载中心|资源中心/})).toBeNull();
    expect(screen.getByRole('heading',{name:'设置',level:1})).toBeVisible();
    expect(screen.queryByRole('combobox',{name:'日志级别'})).toBeNull();
    expect(!!categories.queryByRole('button',{name:'仿真控制台'})).toBe(access === 'workspace');
    if (access === 'view') {
      expect(location.pathname).toBe('/settings/resources');
      expect(categories.queryByRole('button',{name:'浏览器存储'})).toBeNull();
      expect(categories.getByRole('button',{name:'资源中心'})).toHaveAttribute('aria-current','page');
      expect(screen.getByText('正在同步清单')).toBeVisible();
      expect(screen.queryByRole('button',{name:'申请持久存储'})).toBeNull();
      return;
    }
    expect(location.pathname).toBe('/settings');
    expect(categories.getByRole('button',{name:'浏览器存储'})).toHaveAttribute('aria-current','page');
    expect(screen.getByRole('button',{name:'管理本机资源'})).toBeVisible();
    expect(screen.queryByText('正在同步清单')).toBeNull();
    fireEvent.click(categories.getByRole('button',{name:'资源中心'}));
    expect(location.pathname).toBe('/settings/resources');
    expect(screen.getByText('正在同步清单')).toBeVisible();
  },
);

test.each(['view','download'] as const)('%s users cannot open the simulation console by URL', async access => {
  history.replaceState({}, '', '/settings/console');
  render(<AccountContext.Provider value={viewer(access,true)}><App loading={<p>正在同步清单</p>}/></AccountContext.Provider>);
  await screen.findByText('正在同步清单');
  expect(location.pathname).toBe('/settings/resources');
  const nav = within(screen.getByRole('navigation',{name:'主导航'}));
  expect(nav.getByRole('button',{name:'用户管理'})).toBeVisible();
  expect(nav.queryByRole('button',{name:'项目'})).toBeNull();
  expect(screen.queryByRole('combobox',{name:'日志级别'})).toBeNull();
  expect(screen.queryByRole('button',{name:'仿真控制台'})).toBeNull();
});

test.each(['pending','disabled'] as const)('%s accounts have no legacy resource or settings entry', async state => {
  const account = viewer(state === 'pending' ? 'pending' : 'workspace', true);
  const user = {...account.user, disabled:state === 'disabled'};
  history.replaceState({}, '', state === 'pending' ? '/resources?tab=library' : '/settings/resources');
  render(<AccountContext.Provider value={{...account,user}}><App loading={<p>正在同步清单</p>}/></AccountContext.Provider>);
  await waitFor(() => expect(location.pathname).toBe('/login'));
  expect(screen.queryByRole('navigation',{name:'主导航'})).toBeNull();
  expect(screen.queryByLabelText('设置分类')).toBeNull();
  expect(screen.queryByText('正在同步清单')).toBeNull();
});

test('new passwords require eight characters, a letter and a digit, without whitespace', () => {
  for (const p of [
    'abc1234',
    'abcdefgh',
    '12345678',
    'a1 bcdef',
    'a1\tbcdef',
    'a1\u3000bcdef',
    'a1\ufeffbcdef',
    'abcd1234 ',
    'x'.repeat(128) + '1',
  ]) {
    expect(passwordIssue(p)).not.toBe('');
  }
  for (const p of ['a1234567', 'ABCDEFG9', '4ＡB.重装-冲', 'x'.repeat(127) + '0'])
    expect(passwordIssue(p)).toBe('');
});
