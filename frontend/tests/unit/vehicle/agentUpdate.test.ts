import * as Effect from 'effect/Effect';
import {run} from '@/core/tasks';
import {afterEach,expect,test,vi} from 'vitest';
import type {AgentEvent,AgentInfo,AgentLink,Status} from '@/vehicle/agent';
import type {Connection} from '@/downloads/connection';
import {agentFile,checkAgent,compareRelease,installAgent,installers,sendRelease,type UpdateStatus} from '@/vehicle/agentUpdate';

vi.mock('@/downloads/peer',()=>({hosted:true}));
const resources={bytes:vi.fn<Connection['bytes']>()};
vi.mock('../../../../deploy/site/agent.json',()=>({default:{
  amd64:{release:{arch:'amd64',version:'1.10.0',size:3,signer:'fixture',
    sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',signature:'mock'},
    installer:{size:123,sha256:'a'.repeat(64)}},
  arm64:{release:{arch:'arm64',version:'1.10.0',size:5,signer:'fixture',sha256:'b'.repeat(64),signature:'mock'},
    installer:{size:10,sha256:'c'.repeat(64)}},
}}));
const current={version:'1.9.1',arch:'amd64',signer:'fixture',managed:true};
const target=installers.amd64.release;
const bytes=(s:string)=>new TextEncoder().encode(s).buffer;
const signal=()=>new AbortController().signal;
type Message=Parameters<AgentLink['send']>[0];

function transport(agent?:AgentInfo) {
  const reads=new Set<()=>void>(),events=new Set<(e:AgentEvent)=>void>();
  const status:Status={phase:'offline',agent,buses:[],shortcuts:[]};
  const change=(phase:Status['phase'])=>{status.phase=phase;reads.forEach(f=>f());};
  return {
    connect:vi.fn(()=>Effect.sync(()=>change('connected'))),
    disconnect:vi.fn(()=>change('offline')),
    listen:(fn:(e:AgentEvent)=>void)=>{events.add(fn);return ()=>{events.delete(fn);};},
    subscribe:(fn:()=>void)=>{reads.add(fn);return ()=>{reads.delete(fn);};},
    send:vi.fn((_msg:Message)=>true),
    snapshot:()=>status,
    emit:(e:AgentEvent)=>events.forEach(f=>f(e)),
    update:(state:string,bytes?:number)=>events.forEach(f=>f({type:'update',state,bytes})),
    pending:()=>events.size+reads.size,
  };
}
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks();});

test('only a managed device with a supported architecture, matching signer and older version is eligible',()=>{
  expect(compareRelease().manual).toBe(true);
  expect(compareRelease({...current,managed:false}).manual).toBe(true);
  expect(compareRelease(current).available).toBe(true);
  expect(compareRelease({...current,arch:'arm64'}).release?.arch).toBe('arm64');
  for(const part of [{version:'2.0.0'},{version:'1.10.0'},{version:'1.9.09'},{version:'test'},
    {signer:'different'},{arch:'other'},{arch:'constructor'}])
    expect(compareRelease({...current,...part}).available).toBeFalsy();
});

test('checking a device reads its login response, disconnects and sends no commands',async()=>{
  const link=transport(current);
  const result=await run(checkAgent(Effect.succeed(link)),signal());
  expect(result.available).toBe(true);
  expect(link.send).not.toHaveBeenCalled();
  expect(link.disconnect).toHaveBeenCalledOnce();
  expect(link.pending()).toBe(0);
  expect(resources.bytes).not.toHaveBeenCalled();
});

test('installer and update files use separate digest-bound paths on the resource channel',async()=>{
  const abort=signal();
  resources.bytes.mockReturnValue(Effect.succeed(bytes('abc')));
  await run(agentFile('arm64','installer',vi.fn(),resources),abort);
  expect(resources.bytes).toHaveBeenCalledWith('/agents/arena-agent-linux-arm64-'+'c'.repeat(64)+'.tar.gz',
    expect.objectContaining({hash:'c'.repeat(64),expected:10}));
  await run(agentFile('amd64','release',vi.fn(),resources),abort);
  expect(resources.bytes).toHaveBeenLastCalledWith('/agents/arena-agent-linux-amd64-'+target.sha256+'.bin',
    expect.objectContaining({hash:target.sha256,expected:target.size}));
});

test('sends a single batch per acknowledgement and requires explicit restart confirmation',async()=>{
  const link=transport(),size=2*262144+7,release={...target,size};
  const job=run(sendRelease(link,release,new Uint8Array(size),vi.fn()));
  expect(link.send.mock.calls).toEqual([[{type:'update.begin',release}]]);
  link.update('receiving');
  expect(link.send.mock.calls[1][0]).toHaveLength(262144);
  link.update('progress',262144);
  expect(link.send.mock.calls[2][0]).toHaveLength(262144);
  link.update('progress',524288);
  expect(link.send.mock.calls[3][0]).toHaveLength(7);
  expect(link.send).toHaveBeenCalledTimes(4);
  link.update('progress',size);
  expect(link.send).toHaveBeenLastCalledWith({type:'update.commit'});
  link.update('restarting');
  await job;
  expect(link.pending()).toBe(0);
});

test('busy, early restart, wrong offsets, lost connections and cancellation do not commit or retry',async()=>{
  for(const failure of ['busy','untrusted','mismatch','storage','not_newer','restarting','progress','disconnect','cancel']){
    const link=transport(),controller=new AbortController();
    const job=run(sendRelease(link,target,new Uint8Array(3),vi.fn()),controller.signal);
    link.update('receiving');
    if(failure==='disconnect')link.emit({type:'offline'});
    else if(failure==='cancel')controller.abort();
    else link.update(failure,2);
    await expect(job).rejects.toThrow();
    link.update('progress',3);
    expect(link.send).toHaveBeenCalledTimes(2);
    expect(link.pending()).toBe(0);
  }
});

test.each(['first','last','commit'])('synchronous cancellation on %s progress cannot send another write',async point=>{
  const link=transport(),controller=new AbortController();
  const job=run(sendRelease(link,target,new Uint8Array(3),status=>{
    if(point==='commit'?status.step==='commit':status.fraction===(point==='first'?0:1))
      controller.abort(Error('已取消传输。'));
  }),controller.signal);
  link.update('receiving');
  link.update('progress',3);
  await expect(job).rejects.toThrow('已取消传输');
  expect(link.send).toHaveBeenCalledTimes(point==='first'?1:2);
  expect(link.pending()).toBe(0);
});

test.each([true,false])('a synchronous disconnect is classified by whether commit was queued (%s)',async accepted=>{
  const link=transport(), progress:UpdateStatus[]=[];
  link.send.mockImplementation(msg=>{
    if(!(msg instanceof Uint8Array)&&msg.type==='update.commit'){
      link.emit({type:'offline'});
      return accepted;
    }
    return true;
  });
  const job=run(sendRelease(link,target,new Uint8Array(3),step=>progress.push(step)));
  link.update('receiving');link.update('progress',3);
  await expect(job).rejects.toThrow(accepted?'尚未确认':'无法发送');
  expect(progress.at(-1)).toEqual({step:'commit',submitted:accepted});
  expect(link.send).toHaveBeenCalledTimes(3);
  expect(link.pending()).toBe(0);
});

test('an explicit digest rejection after commit is not an uncertain restart',async()=>{
  const link=transport();
  const result=run(sendRelease(link,target,new Uint8Array(3),vi.fn()));
  link.update('receiving');link.update('progress',3);link.update('mismatch');
  await expect(result).rejects.toMatchObject({kind:'rejected', message:expect.stringContaining('保持不变')});
  expect(link.send).toHaveBeenCalledTimes(3);
  expect(link.pending()).toBe(0);
});

test('commit is never replayed after a disconnect or timeout',async()=>{
  vi.useFakeTimers();
  for(const disconnect of [true,false]){
    const link=transport();
    const job=run(sendRelease(link,target,new Uint8Array(3),vi.fn()));
    link.update('receiving');link.update('progress',3);
    if(disconnect)link.emit({type:'offline'});else vi.advanceTimersByTime(17000);
    await expect(job).rejects.toThrow('尚未确认');
    expect(link.send).toHaveBeenCalledTimes(3);
    expect(link.pending()).toBe(0);
  }
});

test('stops on corrupt data or a changed device before sending the first update message',async()=>{
  const link=transport({...current,arch:'arm64'}),open=vi.fn(()=>link);
  resources.bytes.mockReturnValueOnce(Effect.succeed(bytes('ab!'))).mockReturnValueOnce(Effect.succeed(bytes('abc')));
  await expect(run(installAgent(Effect.sync(open),current,vi.fn(),resources),signal())).rejects.toThrow('摘要');
  expect(open).not.toHaveBeenCalled();
  await expect(run(installAgent(Effect.sync(open),current,vi.fn(),resources),signal())).rejects.toThrow('设备或版本');
  expect(link.send).not.toHaveBeenCalled();
  expect(link.disconnect).toHaveBeenCalledOnce();
});

test.each([true,false])('requires a second login to distinguish activation from rollback (%s)',async success=>{
  vi.useFakeTimers();
  resources.bytes.mockReturnValue(Effect.succeed(bytes('abc')));
  const upload=transport(current),verify=transport({...current,version:success?target.version:current.version});
  const open=vi.fn<()=>typeof upload>().mockReturnValueOnce(upload).mockReturnValueOnce(verify);
  const events:UpdateStatus[]=[];
  upload.send.mockImplementation(msg=>{
    if(msg instanceof Uint8Array)upload.update('progress',msg.byteLength);
    else if(msg.type==='update.begin')upload.update('receiving');
    else if(msg.type==='update.commit')upload.update('restarting');
    return true;
  });
  const result=run(installAgent(Effect.sync(open),current,p=>events.push(p),resources),signal());
  const check=success?expect(result).resolves.toMatchObject({info:{version:target.version}}):expect(result).rejects.toThrow('回退');
  await vi.waitFor(()=>expect(events.at(-1)?.step).toBe('verify'));
  expect(verify.connect).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2500);
  await check;
  expect(open).toHaveBeenCalledTimes(2);
  expect(verify.send).not.toHaveBeenCalled();
  expect(upload.disconnect).toHaveBeenCalledOnce();
  expect(verify.disconnect).toHaveBeenCalledOnce();
});
