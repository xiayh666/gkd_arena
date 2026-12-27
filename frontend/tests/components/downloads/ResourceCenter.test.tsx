import * as Effect from 'effect/Effect';
import {MemoryRouter, useLocation} from 'react-router-dom';
import {afterEach, expect, test, vi} from 'vitest';
import {AccountContext, type Access, type Account} from '@/accounts/account';
import ResourceCenter from '@/downloads/ResourceCenter';
import {ResourcePeer} from '@/downloads/peer';
import {act, cleanup, fireEvent, render, screen, waitFor} from '../../fixtures/render';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Location() {
  const {pathname, search, hash} = useLocation();
  return <output aria-label="当前路径">{pathname + search + hash}</output>;
}

function open(suffix: string, access?: Access) {
  const account: Account | null = !access ? null : {
    user:{id:9, username:'测试用户', owner:false, access, disabled:false, revision:1, created:1, lastLogin:1},
    pending:0, refresh:() => Effect.void, signOut:Effect.void,
  };
  render(<AccountContext.Provider value={account}>
    <MemoryRouter initialEntries={['/settings/resources' + suffix]}>
      <main><h1>设置</h1><ResourceCenter/></main>
      <Location/>
    </MemoryRouter>
  </AccountContext.Provider>);
}

function emptyCatalog() {
  return vi.spyOn(ResourcePeer.prototype, 'buffer').mockResolvedValue(new TextEncoder().encode(
    JSON.stringify({items:[], facets:{}, total:0, revision:'1'}),
  ).buffer);
}

test('the settings section retains keyboard focus and unrelated parameters while changing resource tabs', async () => {
  const catalog = emptyCatalog();
  const persist = vi.fn(async () => false);
  vi.stubGlobal('navigator', {storage:{persist, persisted:async () => false}, userAgent:navigator.userAgent, platform:navigator.platform});
  open('?keep=1&tab=local#packs', 'download');
  const title = await screen.findByRole('heading',{level:2, name:'资源中心'});
  expect(screen.getAllByRole('main')).toHaveLength(1);
  expect(screen.getAllByRole('heading',{level:1})).toHaveLength(1);
  expect(screen.getByRole('button',{name:'重新检查本机资源'})).toBeVisible();
  expect(screen.queryByRole('button',{name:'申请持久存储'})).toBeNull();
  expect(catalog).not.toHaveBeenCalled();
  const tab = screen.getByRole('tab',{name:'资源库'});
  act(() => tab.focus());
  fireEvent.click(tab);
  expect(await screen.findByText('没有符合条件的资源包')).toBeVisible();
  expect(screen.getByLabelText('当前路径')).toHaveTextContent('/settings/resources?keep=1&tab=library#packs');
  expect(screen.getByRole('button',{name:'刷新资源库'})).toBeVisible();
  expect(screen.getByRole('heading',{level:2})).toBe(title);
  expect(tab).toHaveFocus();
  expect(tab).toHaveAttribute('aria-selected','true');
  expect(persist).not.toHaveBeenCalled();
});

test('a view-only account cannot select local resources or the host installer by URL', async () => {
  emptyCatalog();
  const fetch = vi.fn();
  vi.stubGlobal('fetch',fetch);
  open('?tab=local&target=server', 'view');
  expect(await screen.findByText('仅浏览')).toBeVisible();
  expect(screen.getByRole('button',{name:'刷新资源库'})).toBeVisible();
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(screen.queryByRole('button',{name:'刷新安装状态'})).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test('the local installer reads only when selected and switching back clears only its own parameter', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({configured:true, packages:[
    {id:'field', name:'测试场地', category:'场地', version:'1', requires:[], total:10, done:10, state:'installed'},
  ]}));
  vi.stubGlobal('fetch',fetch);
  open('?tab=local#packs');
  const server = await screen.findByRole('tab',{name:'仿真服务'});
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(server);
  expect(await screen.findByText('全部资源已就绪')).toBeVisible();
  expect(screen.getByLabelText('当前路径')).toHaveTextContent('/settings/resources?tab=local&target=server#packs');
  expect(fetch).toHaveBeenCalledWith('/api/v1/resources',expect.objectContaining({cache:'no-store'}));
  fireEvent.click(screen.getByRole('tab',{name:'本机资源'}));
  await waitFor(() => expect(screen.getByLabelText('当前路径')).toHaveTextContent('/settings/resources?tab=local#packs'));
  expect(fetch).toHaveBeenCalledOnce();
});
