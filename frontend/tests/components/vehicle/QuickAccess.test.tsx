import * as Effect from 'effect/Effect';
import {MemoryRouter,useLocation,useNavigate,type NavigateFunction} from 'react-router-dom';
import {afterEach,expect,test,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '../../fixtures/render';
import NucDevices from '@/vehicle/NucDevices';
import {useDevices,type Devices} from '@/vehicle/useDevices';
import type {Nuc} from '@/vehicle/registry';
import {inspectAccess} from '@/vehicle/enrollment/certificates';
import {downloadSetup} from '@/vehicle/enrollment/setup';
import {joinPrefix,joinRoute} from '@/vehicle/enrollment/invitation';
import {publicProfile,type VerifiedAccess} from '@/vehicle/enrollment/profile';

vi.mock('@/vehicle/useDevices',()=>({useDevices:vi.fn()}));
vi.mock('@/vehicle/enrollment/certificates',()=>({inspectAccess:vi.fn()}));
vi.mock('@/vehicle/enrollment/setup',()=>({
  downloadSetup:vi.fn(),installerKind:()=>'preview',officialSite:'https://arena.example',
}));

const host='192.168.27.40';
const frame=joinPrefix+host+'~'+'a'.repeat(64)+'~'+'b'.repeat(64);
const access:VerifiedAccess={profile:publicProfile({host,root:'fixture-root',certificate:'fixture-leaf'}),
  fingerprint:Array(32).fill('AB').join(':'),expires:Date.now()+86400_000*90,authority:'fixture'};
const previous:Nuc={id:'a',host,user:'operator',name:'Lab',port:17904,revision:'1'};
const button=(name:string)=>screen.getByRole('button',{name});
const click=(name:string)=>fireEvent.click(button(name));
const edit=(name:string,value:string)=>fireEvent.change(screen.getByLabelText(name),{target:{value}});
const tab=(name:string)=>fireEvent.click(screen.getByRole('tab',{name}));
const trust=()=>fireEvent.click(screen.getByRole('checkbox',{name:/核对完整指纹/}));
const input='NUC IP 或接入链接';

afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.resetAllMocks();});

function fixture(hash='#connect',devices:Nuc[]=[]){
  const sockets:Channel[]=[];
  class Channel {
    constructor(readonly url:string){sockets.push(this);}
    onopen?:()=>void;
    onerror?:()=>void;
    close=vi.fn();
    send=vi.fn();
  }
  vi.stubGlobal('WebSocket',Channel);
  const save=vi.fn();
  vi.mocked(useDevices).mockReturnValue({devices,scope:'local',save,loading:false} as unknown as Devices);
  vi.mocked(inspectAccess).mockResolvedValue(access);
  let current='',navigate!:NavigateFunction;
  function RouterProbe(){
    navigate=useNavigate();
    const location=useLocation();
    current=location.pathname+location.search+location.hash;
    return <NucDevices/>;
  }
  render(<MemoryRouter initialEntries={[joinRoute+hash]}><RouterProbe/></MemoryRouter>);
  return {sockets,save,current:()=>current,open:(fragment:string)=>act(()=>{void navigate(joinRoute+fragment);})};
}

test('an IP stays offline until the user checks it, then advances once, without saving or logging in',async()=>{
  const f=fixture();
  await screen.findByLabelText(input);
  edit(input,host);
  expect(f.current()).toBe(joinRoute);
  expect(f.sockets).toHaveLength(0);
  click('检查并继续');
  await waitFor(()=>expect(f.sockets).toHaveLength(1));
  expect(f.sockets[0].url).toBe('wss://'+host+':17904/v1/session');
  act(()=>f.sockets[0].onopen!());
  expect(await screen.findByText(/通道可达，未尝试 SSH 登录/)).toBeVisible();
  expect(screen.getByLabelText(/IP 或主机名/)).toHaveValue(host);
  expect(screen.getByLabelText(/SSH 密码/)).toHaveValue('');
  expect(f.sockets[0].send).not.toHaveBeenCalled();
  expect(f.sockets[0].close).toHaveBeenCalledOnce();
  expect(f.sockets).toHaveLength(1);
  expect(f.save).not.toHaveBeenCalled();
});

test('opening a link consumes the fragment, confirms a fingerprint locally and reuses an existing record',async()=>{
  const f=fixture(frame,[previous]);
  await screen.findByText(host+':17904');
  expect(f.current()).toBe(joinRoute);
  expect(button('下载根证书')).toBeDisabled();
  expect(screen.queryByRole('button',{name:'仅填入资料'})).toBeNull();
  trust();
  expect(button('下载根证书')).toBeEnabled();
  click('仅填入资料');
  expect(await screen.findByText('编辑 NUC')).toBeVisible();
  expect(screen.getByLabelText(/设备名称/)).toHaveValue('Lab');
  expect(screen.getByLabelText(/SSH 密码/)).toBeRequired();
  expect(f.sockets).toHaveLength(0);
  expect(f.save).not.toHaveBeenCalled();
});

test('a later file or navigation retires the previous channel and confirmation',async()=>{
  const f=fixture();
  await screen.findByLabelText(input);
  edit(input,'192.168.27.41');
  click('检查并继续');
  await waitFor(()=>expect(f.sockets[0]?.onopen).toBeDefined());
  const late=f.sockets[0].onopen!;
  fireEvent.drop(screen.getByText(/拖入 \.arena-nuc/),{dataTransfer:{files:[{size:512,text:async()=>'input'}]}});
  await screen.findByText(host+':17904');
  expect(f.sockets[0].close).toHaveBeenCalledOnce();
  act(()=>late());
  trust();
  f.open('#setup');
  await screen.findByLabelText('NUC 局域网 IP');
  expect(screen.getByLabelText('NUC 局域网 IP')).toHaveValue('');
  f.open('#connect');
  await screen.findByLabelText(input);
  expect(screen.getByLabelText(input)).toHaveValue('');
  edit(input,'https://other.example'+joinRoute+frame);
  await screen.findByText(host+':17904');
  expect(button('下载根证书')).toBeDisabled();
  expect(f.save).not.toHaveBeenCalled();
  expect(f.sockets).toHaveLength(1);
});

test('incomplete invitations cannot open a channel and a tab switch cancels an explicit check',async()=>{
  const f=fixture(joinPrefix+'broken');
  expect(await screen.findByText(/接入链接不完整/)).toBeVisible();
  expect(inspectAccess).not.toHaveBeenCalled();
  expect(f.sockets).toHaveLength(0);
  edit(input,host);
  click('检查并继续');
  await waitFor(()=>expect(f.sockets).toHaveLength(1));
  tab('自动安装');
  await waitFor(()=>expect(f.sockets[0].close).toHaveBeenCalledOnce());
  expect(f.sockets[0].send).not.toHaveBeenCalled();
  expect(f.save).not.toHaveBeenCalled();
});

test('installer generation is explicit, never asks for a password and leaves additional origins unchecked',async()=>{
  const f=fixture('#setup');
  await screen.findByLabelText('NUC 局域网 IP');
  expect(button('生成安装文件')).toBeDisabled();
  expect(screen.queryByLabelText(/密码/)).toBeNull();
  edit('NUC 局域网 IP',host);
  edit('普通 SSH 用户名','root');
  expect(button('生成安装文件')).toBeDisabled();
  edit('普通 SSH 用户名','operator');
  expect(screen.getByRole('checkbox',{name:/同时允许/})).not.toBeChecked();
  expect(downloadSetup).not.toHaveBeenCalled();
  vi.mocked(downloadSetup).mockReturnValue(Effect.succeed({
    filename:'arena-install-12345678.sh',command:'bash arena-install-12345678.sh',digest:'a'.repeat(64),
  }));
  click('生成安装文件');
  expect(await screen.findByText('bash arena-install-12345678.sh')).toBeVisible();
  expect(downloadSetup).toHaveBeenCalledWith(expect.objectContaining({
    host,user:'operator',action:'install',allowOrigin:false,existing:undefined,
  }),undefined);
  expect(f.save).not.toHaveBeenCalled();
  expect(f.sockets).toHaveLength(0);
});

test('only an explicitly checked record follows a matching grant and errors preserve the form',async()=>{
  const f=fixture(frame);
  await screen.findByText(host+':17904');
  trust();
  tab('自动安装');
  expect(screen.getByLabelText('NUC 局域网 IP')).toHaveValue(host);
  expect(screen.getByText('放行新电脑')).toBeVisible();
  edit('普通 SSH 用户名','operator');
  vi.mocked(downloadSetup).mockReturnValue(Effect.fail(Error('生成失败')));
  click('生成维护文件');
  await screen.findByText('生成失败');
  expect(downloadSetup).toHaveBeenCalledWith(expect.objectContaining({action:'allow',existing:access}),undefined);
  edit('NUC 局域网 IP','192.168.27.42');
  click('生成维护文件');
  await waitFor(()=>expect(downloadSetup).toHaveBeenLastCalledWith(expect.objectContaining({existing:undefined}),undefined));
  expect(f.sockets).toHaveLength(0);
  expect(f.save).not.toHaveBeenCalled();
});

test('the empty library opens each task directly and keeps all vehicle actions explicit',async()=>{
  const f=fixture('');
  expect(screen.queryByLabelText('搜索 NUC')).toBeNull();
  click('安装 Agent');
  expect(screen.getByRole('tab',{name:'自动安装'})).toHaveAttribute('aria-selected','true');
  expect(button('生成安装文件')).toBeDisabled();
  click('关闭');
  click('手动添加 NUC');
  expect(screen.getByRole('dialog',{name:'添加 NUC'})).toBeVisible();
  click('取消');
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  click('快速接入');
  expect(button('检查并继续')).toBeDisabled();
  expect(screen.getByRole('button',{name:'选择接入文件'})).toBeEnabled();
  expect(f.sockets).toHaveLength(0);
  expect(downloadSetup).not.toHaveBeenCalled();
  expect(f.save).not.toHaveBeenCalled();
});

test('a tab switch preserves the input, cancels pending generation and clears optional origin access',async()=>{
  const f=fixture();
  await screen.findByLabelText(input);
  edit(input,host);
  tab('自动安装');
  edit('NUC 局域网 IP',host);
  edit('普通 SSH 用户名','operator');
  const grant=()=>screen.getByRole('checkbox',{name:/同时允许/});
  fireEvent.click(grant());
  expect(grant()).toBeChecked();
  edit('NUC 局域网 IP','192.168.27.43');
  expect(grant()).not.toBeChecked();
  fireEvent.click(grant());
  const cancelled=vi.fn();
  vi.mocked(downloadSetup).mockReturnValue(Effect.ensuring(Effect.never,Effect.sync(cancelled)));
  click('生成安装文件');
  await screen.findByRole('button',{name:'取消生成'});
  tab('接入已有设备');
  await waitFor(()=>expect(cancelled).toHaveBeenCalledOnce());
  expect(screen.getByLabelText(input)).toHaveValue(host);
  expect(screen.queryByRole('button',{name:'取消生成'})).toBeNull();
  tab('自动安装');
  expect(screen.getByLabelText('NUC 局域网 IP')).toHaveValue('192.168.27.43');
  expect(screen.getByLabelText('普通 SSH 用户名')).toHaveValue('operator');
  expect(grant()).not.toBeChecked();
  expect(button('生成安装文件')).toBeEnabled();
  expect(downloadSetup).toHaveBeenCalledOnce();
  expect(f.sockets).toHaveLength(0);
  expect(f.save).not.toHaveBeenCalled();
});

test('library filtering and expiry use stored records without polling a vehicle',()=>{
  const expired={...previous,access:{profile:access.profile,expires:Date.now()-1000}};
  const f=fixture('',[expired,{...previous,id:'b',user:'guest',name:'Spare',host:'fixture.invalid'}]);
  expect(screen.getByText('证书已过期')).toBeVisible();
  expect(screen.getByText('未保存证书')).toBeVisible();
  edit('搜索 NUC','guest');
  expect(button('编辑 Spare')).toBeEnabled();
  expect(screen.queryByRole('button',{name:'编辑 Lab'})).toBeNull();
  click('清空搜索');
  expect(button('编辑 Lab')).toBeEnabled();
  expect(f.sockets).toHaveLength(0);
  expect(f.save).not.toHaveBeenCalled();
  expect(inspectAccess).not.toHaveBeenCalled();
});
