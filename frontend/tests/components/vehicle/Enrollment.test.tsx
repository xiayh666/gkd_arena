import {afterEach,expect,test,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '../../fixtures/render';
import NucDialog from '@/vehicle/NucDialog';
import type {Devices} from '@/vehicle/useDevices';
import type {Nuc} from '@/vehicle/registry';
import {publicProfile,type VerifiedAccess} from '@/vehicle/enrollment/profile';
import {inspectAccess,issueAccess} from '@/vehicle/enrollment/certificates';

vi.mock('@/vehicle/enrollment/certificates',()=>({inspectAccess:vi.fn(),issueAccess:vi.fn()}));

const host='192.168.50.8';
const access:VerifiedAccess={profile:publicProfile({host,root:'public root',certificate:'public leaf'}),
  expires:Date.now()+90*86400000,authority:'fixture',fingerprint:Array(32).fill('AB').join(':')};
const known:Nuc={id:'n',name:'Previously saved',user:'operator',host,port:17904,revision:'1'};
const button=(name:string)=>screen.getByRole('button',{name});
const tab=(name:string)=>fireEvent.click(screen.getByRole('tab',{name}));
const pick=(text='input')=>fireEvent.change(screen.getByLabelText('接入文件'),{target:{files:[{size:128,text:async()=>text}]}});
const trust=()=>screen.getByRole('checkbox',{name:/核对/});

afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.resetAllMocks();});
function fixture(previous?:Nuc){
  const socket=vi.fn();
  vi.stubGlobal('WebSocket',socket);
  const save=vi.fn(async(entry:Nuc)=>({_tag:'Success',success:entry}));
  render(<NucDialog registry={{save} as unknown as Devices} device={previous} onClose={vi.fn()} onSaved={vi.fn()}/>);
  const open=()=>fireEvent.click(button('证书与接入'));
  return {save,socket,open};
}

test('opening and importing stay local, verify before download or use, and return without saving credentials',async()=>{
  const f=fixture(known);
  const password=screen.getByLabelText(/SSH 密码/);
  fireEvent.change(password,{target:{value:'typed-before-import'}});
  f.open();
  expect(button('填入设备')).toBeDisabled();
  vi.mocked(inspectAccess).mockResolvedValue(access);
  pick();
  await screen.findByText(host+':17904');
  expect(button('下载根证书')).toBeDisabled();
  expect(button('填入设备')).toBeDisabled();
  expect(screen.queryByRole('button',{name:'检查连接'})).toBeNull();
  fireEvent.click(trust());
  expect(button('下载根证书')).toBeEnabled();
  expect(button('检查连接')).toBeEnabled();
  expect(f.socket).not.toHaveBeenCalled();
  fireEvent.click(button('填入设备'));
  expect(password).toHaveValue('');
  expect(password).toBeRequired();
  expect(f.save).not.toHaveBeenCalled();
  fireEvent.change(password,{target:{value:'new-input'}});
  fireEvent.click(button('保存'));
  await waitFor(()=>expect(f.save).toHaveBeenCalledOnce());
  expect(f.save).toHaveBeenCalledWith({...known,access:{profile:access.profile,expires:access.expires}},'new-input',known);
  expect(f.socket).not.toHaveBeenCalled();
});

test('a new input invalidates a confirmation immediately and a cancelled parse cannot apply a late file',async()=>{
  const f=fixture();
  f.open();
  vi.mocked(inspectAccess).mockResolvedValueOnce(access).mockRejectedValueOnce(Error('无效的文件'));
  pick();
  await screen.findByText(host+':17904');
  fireEvent.click(trust());
  pick('changed');
  expect(button('填入设备')).toBeDisabled();
  expect(await screen.findByText('无效的文件')).toBeVisible();
  let finish!:(value:VerifiedAccess)=>void;
  vi.mocked(inspectAccess).mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
  pick();
  await waitFor(()=>expect(finish).toBeDefined());
  fireEvent.click(button('关闭'));
  await act(async()=>{finish(access);});
  expect(screen.getByLabelText(/IP 或主机名/)).toHaveValue('');
  expect(f.save).not.toHaveBeenCalled();
  expect(f.socket).not.toHaveBeenCalled();
});

test('stored public metadata is rechecked before reuse and is detached when the address changes',async()=>{
  const f=fixture({...known,access:{profile:access.profile,expires:access.expires}});
  vi.mocked(inspectAccess).mockResolvedValue(access);
  f.open();
  fireEvent.click(button('查看已存证书'));
  await screen.findByText(host+':17904');
  expect(inspectAccess).toHaveBeenCalledWith(JSON.stringify(access.profile));
  expect(button('导出接入文件')).toBeEnabled();
  fireEvent.click(button('关闭'));
  fireEvent.change(screen.getByLabelText(/IP 或主机名/),{target:{value:'robot.local'}});
  f.open();
  expect(screen.queryByText('查看已存证书')).toBeNull();
  expect(f.socket).not.toHaveBeenCalled();
});

test('signing is explicit, clears a request after a host change and never runs an administrator command',async()=>{
  const f=fixture();
  f.open();
  tab('签发证书');
  const ip=screen.getByLabelText('NUC 局域网 IP');
  const csr=screen.getByLabelText('证书请求（CSR）');
  const edit=(input:HTMLElement,value:string)=>fireEvent.change(input,{target:{value}});
  edit(ip,host);
  edit(csr,'-----BEGIN PRIVATE KEY-----');
  expect(csr).toHaveValue('');
  expect(button('在本机签发')).toBeDisabled();
  edit(csr,'public request');
  edit(ip,'192.168.50.9');
  expect(csr).toHaveValue('');
  edit(ip,host);
  edit(csr,'new request');
  expect(issueAccess).not.toHaveBeenCalled();
  vi.mocked(issueAccess).mockResolvedValue(access);
  fireEvent.click(button('在本机签发'));
  await screen.findByText('已在本机签发');
  expect(issueAccess).toHaveBeenCalledWith(host,'new request');
  edit(screen.getByLabelText('NUC 普通用户名'),'operator');
  edit(screen.getByLabelText('调试电脑 IP'),'192.168.50.3');
  expect(screen.getByText(/arena-lan.py install/)).toHaveTextContent('--user operator --client 192.168.50.3');
  fireEvent.click(button('接入这台电脑'));
  expect(button('下载根证书')).toBeDisabled();
  expect(f.save).not.toHaveBeenCalled();
  expect(f.socket).not.toHaveBeenCalled();
});
