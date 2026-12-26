import {act, cleanup, fireEvent, screen, within} from '../../fixtures/render';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {DownloadCenter} from '@/downloads/DownloadCenter';
import {DownloadGate} from '@/downloads/DownloadGate';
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
  const panel=within(await screen.findByRole('dialog'));
  expect(panel.getByText(/本机还缺 1 项/)).toBeVisible();
  expect(panel.queryByText(/机械臂示教/)).toBeNull();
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
  fireEvent.click(screen.getByRole('button',{name:'打开下载中心'}));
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
  render(<DownloadCenter navigation={null}/>);
  expect(downloads.enqueue).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'M3508'}});
  expect(screen.queryByText(/frontend\/dist|assets\/devices/)).toBeNull();
  const item=await screen.findByRole('button',{name:/下载 M3508/});
  fireEvent.click(item);
  expect(downloads.enqueue).toHaveBeenCalledWith([downloads.asset('/assets/devices/dji-m3508.glb')]);
});
