import {afterEach,expect,test,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '../../fixtures/render';
import NucDialog from '@/vehicle/NucDialog';
import type {Nuc} from '@/vehicle/registry';
import type {Devices} from '@/vehicle/useDevices';

const device:Nuc={name:'Fixture',user:'robot',host:'fixture.invalid',port:17904,id:'a',revision:'1'};
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

function fixture(edit?:Nuc){
  const sockets:Channel[]=[];
  class Channel {
    onopen?:()=>void;
    onerror?:()=>void;
    close=vi.fn();
    send=vi.fn();
    constructor(readonly url:string){sockets.push(this);}
  }
  vi.stubGlobal('WebSocket',Channel);
  const save=vi.fn(async(entry:Nuc)=>({_tag:'Success',success:entry}));
  const onSaved=vi.fn();
  const registry={save} as unknown as Devices;
  const view=render(<NucDialog device={edit} registry={registry} onSaved={onSaved} onClose={vi.fn()}/>);
  const host=screen.getByLabelText(/IP 或主机名/);
  const paste=(text:string)=>fireEvent.paste(host,{clipboardData:{getData:()=>text}});
  const check=()=>fireEvent.click(screen.getByRole('button',{name:'检查连接'}));
  return {view,sockets,save,onSaved,host,paste,check};
}

test('a LAN address can be checked before entering credentials or saving a device',async()=>{
  const f=fixture();
  f.paste('https://[fd10:1::5]:18443/');
  expect(f.host).toHaveValue('[fd10:1::5]');
  expect(screen.getByLabelText(/Agent 端口/)).toHaveValue(18443);
  const endpoint='wss://[fd10:1::5]:18443/v1/session';
  expect(screen.getByText(endpoint)).toBeVisible();
  expect(f.sockets).toHaveLength(0);
  f.check();
  await waitFor(()=>expect(f.sockets).toHaveLength(1));
  expect(f.sockets[0].url).toBe(endpoint);
  act(()=>f.sockets[0].onopen!());
  expect(await screen.findByText(/通道可达，未尝试 SSH 登录/)).toBeVisible();
  expect(f.sockets[0].send).not.toHaveBeenCalled();
  expect(f.sockets[0].close).toHaveBeenCalledOnce();
  expect(f.save).not.toHaveBeenCalled();
  f.paste('192.168.20.10:17904');
  expect(screen.queryByText(/通道可达/)).toBeNull();
  expect(f.sockets).toHaveLength(1);
});

test('switching hosts, leaving the page and cancelling release the pending check without stale results',async()=>{
  const f=fixture(device);
  f.check();
  await waitFor(()=>expect(f.sockets).toHaveLength(1));
  const late=f.sockets[0].onopen!;
  f.paste('robot.local:18443');
  await waitFor(()=>expect(f.sockets[0].close).toHaveBeenCalledOnce());
  act(()=>late());
  expect(screen.queryByText(/通道可达/)).toBeNull();
  f.check();
  await waitFor(()=>expect(f.sockets).toHaveLength(2));
  fireEvent.click(screen.getByRole('button',{name:'取消检查'}));
  await waitFor(()=>expect(f.sockets[1].close).toHaveBeenCalledOnce());
  f.check();
  await waitFor(()=>expect(f.sockets).toHaveLength(3));
  fireEvent(window,new Event('pagehide'));
  await waitFor(()=>expect(f.sockets[2].close).toHaveBeenCalledOnce());
  expect(f.sockets.every(s=>!s.send.mock.calls.length)).toBe(true);
  expect(f.save).not.toHaveBeenCalled();
});

test('changing the target retires a typed password and saves the displayed normalized address only',async()=>{
  const f=fixture(device);
  const password=screen.getByLabelText(/SSH 密码/);
  fireEvent.change(password,{target:{value:'test-input'}});
  f.paste('wss://NUC.LAB:8443/v1/session');
  expect(f.host).toHaveValue('nuc.lab');
  expect(password).toHaveValue('');
  expect(password).toBeRequired();
  fireEvent.change(password,{target:{value:'new-test-input'}});
  fireEvent.click(screen.getByRole('button',{name:'保存'}));
  await waitFor(()=>expect(f.onSaved).toHaveBeenCalledOnce());
  expect(f.save).toHaveBeenCalledExactlyOnceWith({...device,host:'nuc.lab',port:8443},'new-test-input',device);
  expect(f.sockets).toHaveLength(0);
});

test('the form rejects insecure addresses and reports a failed handshake without SSH diagnosis',async()=>{
  const f=fixture(device);
  f.paste('https://user@robot.invalid/');
  expect(f.host).toHaveValue('');
  expect(screen.getByText(/地址格式不正确/)).toBeVisible();
  fireEvent.change(f.host,{target:{value:'ws://robot.local:17904/v1/session'}});
  expect(screen.queryByRole('button',{name:'检查连接'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'保存'}));
  expect(f.save).not.toHaveBeenCalled();
  expect(f.sockets).toHaveLength(0);
  f.paste('fd10::abcd');
  f.check();
  await waitFor(()=>expect(f.sockets).toHaveLength(1));
  act(()=>f.sockets[0].onerror!());
  expect(await screen.findByText(/无法建立 WSS 通道/)).toHaveTextContent('本地网络权限');
  expect(screen.queryByText(/SSH 登录失败/)).toBeNull();
  expect(f.sockets[0].send).not.toHaveBeenCalled();
});
