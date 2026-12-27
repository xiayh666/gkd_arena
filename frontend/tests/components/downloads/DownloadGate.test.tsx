import * as Layer from 'effect/Layer';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '../../fixtures/render';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {DownloadCenter} from '@/downloads/DownloadCenter';
import {DownloadGate} from '@/downloads/DownloadGate';
import {connectionFor, ResourceLink} from '@/downloads/connection';
import {DownloadService, type Job} from '@/downloads/library';
import {ResourcePeer} from '@/downloads/peer';
import {run} from '@/core/tasks';
import {renderLibrary} from '../../fixtures/downloads';

const storage = vi.hoisted(()=>new Set<string>());
vi.mock('@/downloads/storage', () => ({
  BrowserFiles: class {
    async keys() { return [...storage]; }
    async get() { return undefined; }
    async put() {}
    async remove(keys: string[]) { keys.forEach(key => storage.delete(key)); }
  },
}));

async function setup() {
  const view = renderLibrary();
  vi.spyOn(view.library, 'enqueue').mockImplementation(() => {});
  await run(view.library.initialize());
  return view;
}

beforeEach(() => { storage.clear(); });
afterEach(()=>{cleanup();vi.restoreAllMocks();});

test('resource views show a single route during transfer and none while queued or verifying', async () => {
  const {library} = await setup();
  const file = library.asset('/assets/devices/dji-m3508.glb')!;
  const jobs = new Map<string, Job>([[file.sha256, {state:'queued', done:0}]]);
  vi.spyOn(library, 'jobs', 'get').mockReturnValue(jobs);
  // Like ResourcePeer.route, keep the same snapshot until the route changes.
  const route = {transport:'webrtc', network:'lan'} as const;
  const link = {...connectionFor(new ResourcePeer()), route: () => route};
  const overrides = Layer.merge(Layer.succeed(DownloadService, library), Layer.succeed(ResourceLink, link));
  const {rerender} = render(<DownloadCenter/>, {overrides});
  expect(screen.queryByTitle('下载通道')).toBeNull();
  jobs.set(file.sha256, {state:'downloading', done:1});
  rerender(<DownloadCenter/>);
  expect(screen.getByTitle('下载通道')).toHaveTextContent('局域网直连');
  const gate = () => <DownloadGate urls={[file.url]} subject="设备预览" onDefer={vi.fn()}>预览</DownloadGate>;
  rerender(gate());
  expect(await screen.findByTitle('下载通道')).toHaveTextContent('局域网直连');
  jobs.set(file.sha256, {state:'verifying', done:file.size});
  rerender(gate());
  expect(screen.queryByTitle('下载通道')).toBeNull();
});

test('the in-place panel excludes installed and unrelated assets, cancel does not download',async()=>{
  const {library: downloads, mount: render} = await setup();
  const world=downloads.packs.find(p=>p.id==='world')!.files[0];
  const robot=downloads.packs.find(p=>p.id==='heavy')!.files[0];
  const close=vi.fn();
  storage.add(world.sha256);
  await run(downloads.scan);
  render(<DownloadGate urls={[world.url,robot.url,robot.url]} subject="场景预览" onDefer={close}>
    <div>场景已挂载</div>
  </DownloadGate>);
  const panel=within(await screen.findByRole('dialog',{name:'资源中心'}));
  expect(panel.getByText(/本机还缺 1 项/)).toBeVisible();
  expect(panel.queryByText(/机械臂模型|示教兼容模型/)).toBeNull();
  expect(screen.queryByText('场景已挂载')).toBeNull();
  fireEvent.click(panel.getByRole('button',{name:'暂不下载'}));
  expect(close).toHaveBeenCalledOnce();
  expect(downloads.enqueue).not.toHaveBeenCalled();
});

test('a viewer resumes in the same place only when the requested file is present',async()=>{
  const {library: downloads, mount: render} = await setup();
  const url='/assets/devices/dji-m3508.glb?appearance=2';
  const file=downloads.asset(url)!;
  render(<DownloadGate urls={[url]} subject="设备预览"><div>电机预览已挂载</div></DownloadGate>);
  expect(downloads.enqueue).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'打开资源中心'}));
  expect(downloads.enqueue).not.toHaveBeenCalled();
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button',{name:/^下载 /}));
  expect(downloads.enqueue).toHaveBeenCalledWith([file]);
  storage.add(file.sha256);
  await act(async()=>run(downloads.scan));
  expect(await screen.findByText('电机预览已挂载')).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('center search resolves individual motors without showing storage paths',async()=>{
  const {library: downloads, mount: render} = await setup();
  render(<DownloadCenter/>);
  expect(downloads.enqueue).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'M3508'}});
  expect(screen.queryByText(/frontend\/dist|assets\/devices/)).toBeNull();
  const item=await screen.findByRole('button',{name:/下载 M3508/});
  fireEvent.click(item);
  expect(downloads.enqueue).toHaveBeenCalledWith([downloads.asset('/assets/devices/dji-m3508.glb')]);
});

test('local filters and a cancelled removal keep the asset available until removal is confirmed',async()=>{
  const {library, mount} = await setup();
  const file = library.asset('/assets/devices/dji-m3508.glb')!;
  storage.add(file.sha256);
  await run(library.scan);
  mount(<DownloadCenter/>);
  fireEvent.change(screen.getByRole('searchbox',{name:'搜索资源'}),{target:{value:'M3508'}});
  fireEvent.click(screen.getByRole('button',{name:'已下载'}));
  const selected = () => screen.getByRole('button',{name:/^移除 M3508/});
  fireEvent.click(selected());
  const dialog = within(await screen.findByRole('dialog',{name:'移除本机资源？'}));
  fireEvent.click(dialog.getByRole('button',{name:'取消'}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(storage.has(file.sha256)).toBe(true);
  fireEvent.click(selected());
  const confirm = within(await screen.findByRole('dialog',{name:'移除本机资源？'}));
  fireEvent.click(confirm.getByRole('button',{name:'移除'}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByText('没有符合条件的资源')).toBeVisible();
  expect(storage.has(file.sha256)).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'待下载'}));
  expect(await screen.findByRole('button',{name:/^下载 M3508/})).toBeVisible();
  expect(library.enqueue).not.toHaveBeenCalled();
});
