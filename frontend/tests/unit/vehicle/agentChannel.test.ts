import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import {TestClock} from 'effect/testing';
import {expect,test,vi} from 'vitest';
import {checkChannel,channelFailure,channelTimeout} from '@/vehicle/agentChannel';
import {agentEndpoint,agentURL,parseAgentAddress,validHost} from '@/vehicle/registry';

test.each([
  ['192.168.12.10','192.168.12.10',17904],
  ['   NUC-2.lab.lan:18443   ','nuc-2.lab.lan',18443],
  ['robot.local','robot.local',17904],
  ['nuc-1','nuc-1',17904],
  ['fd10:0000:0000:0001::A','[fd10:0:0:1::a]',17904],
  ['[fd10:1::c]:443','[fd10:1::c]',443],
  ['https://robot.local/','robot.local',443],
  ['https://[fd10::2]:17904/','[fd10::2]',17904],
  ['wss://192.168.12.10:19443/v1/session','192.168.12.10',19443],
  ['wss://[fd10::c]/v1/session','[fd10::c]',443],
] as const)('parses one Agent address %s into the same validated WSS endpoint for checking and login',(input,host,port)=>{
  const address=parseAgentAddress(input)!;
  expect(address).toEqual({host,port});
  expect(agentEndpoint(address)).toBe('wss://'+host+':'+port+'/v1/session');
  expect(agentURL({...address,id:'device',name:'nuc',revision:'1',user:'robot'})).toBe(agentEndpoint(address));
});

test('a host keeps an explicit Agent port and raw IPv6 always becomes a bracketed host',()=>{
  expect(parseAgentAddress('workshop.local',8443)).toEqual({host:'workshop.local',port:8443});
  expect(parseAgentAddress('fd10::abcd:443',8443)).toEqual({host:'[fd10::abcd:443]',port:8443});
  expect(validHost('robot.local:443')).toBe(false);
  expect(validHost('robot.local')).toBe(true);
  expect(agentEndpoint({host:'fd10::1',port:17904})).toBe('wss://[fd10::1]:17904/v1/session');
  expect(()=>agentEndpoint({host:'robot.local',port:65536})).toThrow();
  expect(()=>agentURL({id:'d',name:'nuc',host:'robot.local',port:17904,user:'root',revision:'1'})).toThrow(/SSH/);
});

test.each([
  '', 'http://robot.local:17904', 'ws://nuc/v1/session', 'https://user@robot.local',
  'https://robot.local/anything', 'https://robot.local/?name=robot', 'wss://robot.local/v1/session#x',
  'wss://robot.local/a/../v1/session','wss://robot.local/%2Fv1/session', 'robot.local/path',
  '0x7f000001', '192.168.1.010', '127.1', '256.0.0.0', 'robot.local:0', 'robot.local:65536',
  'robot.local:1e3', 'robot.local:443:17904','robot.local\\host','robot.local \n .lan',
  '-bad.local', 'robot..local', 'robot.invalid,other.invalid', '[fe80::1%en0]', '[fd10::1',
  'wss://fd10::1234:443/', 'https://host:', 'https://host//', 'https://robot.local./',
])('rejects malformed or disallowed endpoint %s',input=>{
  expect(parseAgentAddress(input)).toBeUndefined();
});

const target={host:'robot.invalid',port:17904};
function fixture(){
  const close=vi.fn(),send=vi.fn();
  const socket={close,send} as unknown as WebSocket;
  const open=vi.fn((_url:string)=>socket);
  return {socket,open,close,send,check:checkChannel(target,open)};
}

test('channel check opens a single WSS socket, closes it immediately and sends nothing',async()=>{
  const f=fixture();
  expect(f.open).not.toHaveBeenCalled();
  const done=Effect.runPromise(f.check);
  await vi.waitFor(()=>expect(f.open).toHaveBeenCalledExactlyOnceWith('wss://robot.invalid:17904/v1/session'));
  f.socket.onopen!.call(f.socket,new Event('open'));
  await done;
  expect(f.socket.onopen).toBeNull();
  expect(f.socket.onerror).toBeNull();
  expect(f.socket.onclose).toBeNull();
  expect(f.send).not.toHaveBeenCalled();
  expect(f.close).toHaveBeenCalledOnce();
});

test('rejected handshake, cancellation and timeout release the socket without retries',async()=>{
  const failed=fixture();
  const done=Effect.runPromise(Effect.result(failed.check));
  await vi.waitFor(()=>expect(failed.open).toHaveBeenCalledOnce());
  failed.socket.onerror!.call(failed.socket,new Event('error'));
  expect(await done).toMatchObject({_tag:'Failure',failure:{message:channelFailure}});
  expect(failed.close).toHaveBeenCalledOnce();
  const abort=fixture(),timed=fixture();
  await Effect.runPromise(Effect.gen(function*(){
    const pending=yield* Effect.forkChild(abort.check,{startImmediately:true});
    yield* Effect.yieldNow;
    yield* Fiber.interrupt(pending);
    expect(abort.close).toHaveBeenCalledOnce();
    const wait=yield* Effect.forkChild(Effect.result(timed.check),{startImmediately:true});
    yield* TestClock.adjust(10_000);
    expect(yield* Fiber.join(wait)).toMatchObject({_tag:'Failure',failure:{message:channelTimeout}});
  }).pipe(Effect.provide(TestClock.layer())));
  for(const f of [failed,abort,timed]){
    expect(f.close).toHaveBeenCalledOnce();
    expect(f.open).toHaveBeenCalledOnce();
    expect(f.send).not.toHaveBeenCalled();
  }
});

test('invalid endpoints are rejected before creating sockets and browser errors are sanitized',async()=>{
  const open=vi.fn(()=>{throw Error('transport details');});
  const check=(host:string)=>Effect.runPromise(Effect.result(checkChannel({...target,host},open)));
  expect(await check('https://robot.invalid')).toMatchObject({_tag:'Failure'});
  expect(open).not.toHaveBeenCalled();
  expect(await check('robot.invalid')).toMatchObject({_tag:'Failure',failure:{message:channelFailure}});
  expect(open).toHaveBeenCalledOnce();
});
