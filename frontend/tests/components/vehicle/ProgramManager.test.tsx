import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '../../fixtures/render';
import ProgramManagerPanel from '@/vehicle/ProgramManager';
import {useProgramManager} from '@/vehicle/useProgramManager';
import type {ProgramRelease} from '@/vehicle/programProtocol';

vi.mock('@/vehicle/useProgramManager',()=>({useProgramManager:vi.fn()}));
afterEach(()=>{cleanup();vi.clearAllMocks();});
const release:ProgramRelease={id:'heavyctrl',version:'1.2.3',arch:'amd64',size:10,
  sha256:'a'.repeat(64),signer:'b'.repeat(32),signature:'c'.repeat(128)};
const installed={...release,installedAt:'2026-12-27T12:00:00Z',active:true,previous:false};
const device={id:'nuc',name:'Heavy NUC',host:'fixture.invalid',port:17904,user:'robot',revision:'1'};
function state(overrides:Partial<ReturnType<typeof useProgramManager>>={}) {
  return {inventory:{arch:'amd64',signer:release.signer,items:[installed]},offers:[],owner:false,ready:true,
    progress:undefined,error:undefined,notice:undefined,local:undefined,
    check:vi.fn(),catalog:vi.fn(),cancel:vi.fn(),choose:vi.fn(),apply:vi.fn(),...overrides};
}
test('program panel is passive until the operator reads, chooses a package, and confirms the action',()=>{
  const manager=state();
  vi.mocked(useProgramManager).mockReturnValue(manager);
  const view=render(<ProgramManagerPanel scope="local" device={device}/>);
  expect(manager.check).not.toHaveBeenCalled();
  expect(screen.getByText('Heavy NUC')).toBeVisible();
  expect(screen.getByText('当前')).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:'读取已装程序'}));
  expect(manager.check).toHaveBeenCalledOnce();
  const local={...release,version:'1.2.4'};
  vi.mocked(useProgramManager).mockReturnValue({...manager,local});
  view.rerender(<ProgramManagerPanel scope="local" device={device}/>);
  expect(screen.getByText(/本地 · heavyctrl · 1.2.4/)).toBeVisible();
  expect(screen.queryByText('读取服务器目录')).toBeNull();
  expect(manager.apply).not.toHaveBeenCalled();
});
test('admin directory and local signed pair remain separate, and every write has confirmation',()=>{
  const manager=state({owner:true,offers:[{...release,version:'1.2.4'}],local:{...release,version:'1.2.4'}});
  vi.mocked(useProgramManager).mockReturnValue(manager);
  render(<ProgramManagerPanel scope="local" device={device}/>);
  fireEvent.click(screen.getByRole('button',{name:'读取服务器目录'}));
  expect(manager.catalog).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button',{name:'安装本地包'}));
  expect(screen.getByRole('dialog')).toHaveTextContent('Heavy NUC · fixture.invalid:17904');
  expect(manager.apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'确认安装'}));
  expect(manager.apply).toHaveBeenCalledOnce();
  expect(vi.mocked(manager.apply).mock.calls[0][0]).toMatchObject({action:'install',item:{id:'heavyctrl',version:'1.2.4'}});
});

test('only the previous version offers rollback and a new device revision discards pending confirmation',()=>{
  const previous={...installed,version:'1.2.2',active:false,previous:true};
  const older={...installed,version:'1.2.1',active:false};
  const items=[previous,installed,older];
  const manager=state({inventory:{arch:'amd64',signer:release.signer,items}});
  vi.mocked(useProgramManager).mockReturnValue(manager);
  const view=render(<ProgramManagerPanel scope="local" device={device}/>);
  const versions=screen.getByRole('group',{name:'heavyctrl'});
  expect(versions).toHaveTextContent(/1\.2\.3.*当前.*1\.2\.2.*回滚.*1\.2\.1/);
  expect(screen.getAllByText('heavyctrl')).toHaveLength(1);
  expect(items).toEqual([previous,installed,older]);
  expect(screen.getByRole('button',{name:'设为当前'})).toBeEnabled();
  fireEvent.click(screen.getByRole('button',{name:'回滚'}));
  expect(screen.getByRole('dialog')).toHaveTextContent('1.2.2 · amd64');
  expect(screen.getByRole('button',{name:'确认回滚'})).toBeEnabled();
  view.rerender(<ProgramManagerPanel scope="local" device={{...device,revision:'2'}}/>);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(manager.apply).not.toHaveBeenCalled();
});

test('an incompatible local archive gives a reason and no install action',()=>{
  const local={...release,version:'1.2.4'};
  vi.mocked(useProgramManager).mockReturnValue(state({local:{...local,arch:'arm64'}}));
  const view=render(<ProgramManagerPanel scope="local" device={device}/>);
  expect(screen.getByText('程序包架构与设备不符。')).toBeVisible();
  expect(screen.queryByRole('button',{name:'安装本地包'})).toBeNull();
  vi.mocked(useProgramManager).mockReturnValue(state({local:{...local,signer:'0'.repeat(32)}}));
  view.rerender(<ProgramManagerPanel scope="local" device={device}/>);
  expect(screen.getByText('设备不信任此程序包的签名。')).toBeVisible();
  expect(screen.queryByRole('button',{name:'安装本地包'})).toBeNull();
});

test('local preparation shows a version-bound instruction without invoking the device',()=>{
  const manager=state();
  vi.mocked(useProgramManager).mockReturnValue(manager);
  render(<ProgramManagerPanel scope="local" device={device}/>);
  fireEvent.click(screen.getByRole('button',{name:'现场准备'}));
  const account=screen.getByRole('textbox',{name:'现场运行账号'});
  for(const invalid of ['root','robot','two words','-user','a/b']){
    fireEvent.change(account,{target:{value:invalid}});
    expect(screen.getByRole('dialog')).not.toHaveTextContent('--prepare-program');
  }
  fireEvent.change(account,{target:{value:'operator'}});
  expect(screen.getByRole('dialog')).toHaveTextContent(
    'sudo /usr/local/bin/arena-agent --prepare-program heavyctrl@1.2.3 --for-user operator');
  expect(manager.check).not.toHaveBeenCalled();
  expect(manager.apply).not.toHaveBeenCalled();
});
