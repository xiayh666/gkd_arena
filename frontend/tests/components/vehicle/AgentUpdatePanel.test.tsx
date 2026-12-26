import * as Effect from 'effect/Effect';
import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '../../fixtures/render';
import {AgentInstaller,AgentUpdate} from '@/vehicle/AgentUpdatePanel';
import {agentFile,checkAgent,compareRelease,installAgent,installers,uncertain} from '@/vehicle/agentUpdate';
import type {Nuc} from '@/vehicle/registry';

vi.mock('@/downloads/peer',async original=>({
  ...await original<typeof import('@/downloads/peer')>(),hosted:true,
}));
vi.mock('@/vehicle/agentUpdate',async original=>({
  ...await original<typeof import('@/vehicle/agentUpdate')>(),
  checkAgent:vi.fn(),installAgent:vi.fn(),agentFile:vi.fn(),
}));

const device:Nuc={id:'1',name:'Fixture',host:'fixture.invalid',port:17904,user:'fixture',revision:'1'};
const {release}=installers.amd64;
const agent={version:'0.0.1',arch:'amd64',signer:release.signer,managed:true};
const button=(name:string)=>screen.getByRole('button',{name});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.resetAllMocks();});

test('opening the component is passive and installation requires a separate operator action',async()=>{
  vi.mocked(checkAgent).mockReturnValue(Effect.succeed(compareRelease(agent)));
  vi.mocked(installAgent).mockReturnValue(Effect.succeed(compareRelease({...agent,version:release.version})));
  render(<AgentUpdate device={device} scope="local"/>);
  expect(checkAgent).not.toHaveBeenCalled();
  expect(screen.queryByText('安装并重启')).toBeNull();
  fireEvent.click(button('检查更新'));
  const install=await screen.findByRole('button',{name:'安装并重启'});
  expect(checkAgent).toHaveBeenCalledTimes(1);
  expect(installAgent).not.toHaveBeenCalled();
  expect(screen.getByText(/0\.0\.1 · x86_64/)).toBeInTheDocument();
  fireEvent.click(install);
  await screen.findByText('已是最新版本。');
  expect(installAgent).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('安装并重启')).toBeNull();
});

test('old or unmanaged agents show manual migration instructions and cannot be updated online',async()=>{
  vi.mocked(checkAgent).mockReturnValue(Effect.succeed(compareRelease()));
  render(<AgentUpdate device={device} scope="local"/>);
  fireEvent.click(button('检查更新'));
  await screen.findByText(/install\.sh --upgrade/);
  expect(button('Agent 安装包')).toBeInTheDocument();
  expect(screen.queryByText('安装并重启')).toBeNull();
  expect(installAgent).not.toHaveBeenCalled();
});

test('a failed update requires a fresh check before another attempt',async()=>{
  vi.mocked(checkAgent).mockReturnValue(Effect.succeed(compareRelease(agent)));
  vi.mocked(installAgent).mockReturnValue(Effect.fail(Error('设备正在使用中')));
  render(<AgentUpdate device={device} scope="local"/>);
  fireEvent.click(button('检查更新'));
  fireEvent.click(await screen.findByRole('button',{name:'安装并重启'}));
  await screen.findByText('设备正在使用中');
  expect(screen.queryByText('安装并重启')).toBeNull();
  expect(installAgent).toHaveBeenCalledTimes(1);
  expect(button('检查更新')).toBeEnabled();
});

test('leaving after commit requires a new version check and never repeats the install', async () => {
  vi.mocked(checkAgent).mockReturnValue(Effect.succeed(compareRelease(agent)));
  vi.mocked(installAgent).mockImplementation((_open, _previous, report) => Effect.gen(function*() {
    report({step:'commit', submitted:true});
    return yield* Effect.never;
  }));
  render(<AgentUpdate device={device} scope="local"/>);
  fireEvent.click(button('检查更新'));
  fireEvent.click(await screen.findByRole('button',{name:'安装并重启'}));
  await screen.findByText('校验并重启…');
  fireEvent(window, new Event('pagehide'));
  fireEvent(window, new Event('pageshow'));
  await screen.findByText(uncertain);
  expect(button('检查更新')).toBeEnabled();
  expect(screen.queryByText('安装并重启')).toBeNull();
  expect(installAgent).toHaveBeenCalledTimes(1);
  expect(checkAgent).toHaveBeenCalledTimes(1);
});

test('changing a device revision retires the old progress callback and requires a new check',async()=>{
  let late!:Parameters<typeof installAgent>[2];
  const cancelled=vi.fn();
  vi.mocked(checkAgent).mockReturnValue(Effect.succeed(compareRelease(agent)));
  vi.mocked(installAgent).mockImplementation((_open,_previous,report)=>{
    late=report;
    return Effect.ensuring(Effect.never,Effect.sync(cancelled));
  });
  const view=render(<AgentUpdate device={device} scope="local"/>);
  fireEvent.click(button('检查更新'));
  fireEvent.click(await screen.findByRole('button',{name:'安装并重启'}));
  await screen.findByRole('progressbar',{name:'获取更新程序'});
  view.rerender(<AgentUpdate device={{...device,revision:'2'}} scope="local"/>);
  await waitFor(()=>expect(cancelled).toHaveBeenCalledOnce());
  late({step:'commit',submitted:true});
  expect(button('检查更新')).toBeEnabled();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByText('安装并重启')).toBeNull();
  expect(checkAgent).toHaveBeenCalledTimes(1);
});

test('package selection is explicit and closing the dialog cancels an outstanding transfer',async()=>{
  const cancelled=vi.fn();
  vi.mocked(agentFile).mockReturnValue(Effect.ensuring(Effect.never,Effect.sync(cancelled)));
  render(<AgentInstaller/>);
  fireEvent.click(button('Agent 安装包'));
  expect(agentFile).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button',{name:'下载 arm64'}));
  expect(agentFile).toHaveBeenCalledTimes(1);
  const [arch,kind]=vi.mocked(agentFile).mock.calls[0];
  expect([arch,kind]).toEqual(['arm64','installer']);
  expect(button('下载 amd64')).toBeDisabled();
  fireEvent.click(button('取消下载'));
  expect(cancelled).toHaveBeenCalledOnce();
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});
