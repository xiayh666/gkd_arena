import * as Effect from 'effect/Effect';
import {expect,test,vi} from 'vitest';
import {run} from '@/core/tasks';
import type {AgentEvent,AgentLink,Status} from '@/vehicle/agent';
import {acceptsChange,inspectPrograms,packetSize,supported,unconfirmedProgram} from '@/vehicle/programTransfer';

const base={id:'heavyctrl',version:'1.2.3',arch:'amd64' as const,size:10,
  sha256:'a'.repeat(64),signer:'b'.repeat(32),signature:'c'.repeat(128)};
const inventory={arch:'amd64',signer:base.signer,items:[
  {...base,installedAt:'2026-12-27T12:00:00Z',active:true,previous:false},
  {...base,version:'1.2.2',installedAt:'2026-12-26T12:00:00Z',active:false,previous:true},
]};

test('only the selected architecture and signer can be installed',()=>{
  expect(supported(base,'amd64')).toBe(true);
  expect(supported({...base,arch:'any'},'arm64')).toBe(true);
  expect(acceptsChange(inventory,{action:'install',item:{...base,version:'1.2.4'}})).toBe(true);
  expect(acceptsChange(inventory,{action:'install',item:{...base,version:'1.2.4',arch:'arm64'}})).toBe(false);
  expect(acceptsChange(inventory,{action:'install',item:{...base,version:'1.2.4',signer:'0'.repeat(32)}})).toBe(false);
  expect(acceptsChange(inventory,{action:'rollback',item:inventory.items[1]})).toBe(true);
  expect(acceptsChange(inventory,{action:'activate',item:inventory.items[1]})).toBe(false);
});

const target = {...base,version:'1.2.4',size:256*1024+3};
const data = new Uint8Array(target.size);
const listed = {type:'program',state:'listed',items:inventory.items} as const;
function upload() {
  return {before:inventory,change:{action:'install' as const,item:target},data,report:vi.fn(),submitted:vi.fn()};
}

// Replies can be synchronous. Each exchange must subscribe before sending,
// release its listener and reuse exactly one connection through verification.
function script(replies:AgentEvent[],override:Partial<Status>={}) {
  const reads=new Set<()=>void>(),events=new Set<(event:AgentEvent)=>void>();
  const status:Status={phase:'connected',buses:[],shortcuts:[],programs:true,programSigner:base.signer,
    agent:{version:'1.0.0',arch:'amd64',managed:false},...override};
  const link={
    snapshot:()=>status,
    subscribe(fn){reads.add(fn);return ()=>{reads.delete(fn);};},
    listen(fn){events.add(fn);return ()=>{events.delete(fn);};},
    connect:vi.fn<AgentLink['connect']>(()=>Effect.sync(()=>reads.forEach(fn=>fn()))),
    disconnect:vi.fn(),
    send:vi.fn<AgentLink['send']>(()=>{
      const reply=replies.shift();
      if(!reply)return false;
      for(const fn of [...events])fn(reply);
      return true;
    }),
  } satisfies AgentLink;
  return {...link,pending:()=>reads.size+events.size};
}

test('program uploads await cumulative offsets and verify the inactive version on the same connection',async()=>{
  const installed={...inventory.items[0],...target,active:false};
  const link=script([listed,{type:'program',state:'receiving'},
    {type:'program',state:'progress',bytes:256*1024},{type:'program',state:'progress',bytes:target.size},
    {type:'program',state:'installed'},{...listed,items:[...inventory.items,installed]}]);
  const job=upload();
  const result=await run(inspectPrograms(Effect.succeed(link),job));
  expect(result.items.at(-1)).toEqual(installed);
  expect(link.connect).toHaveBeenCalledExactlyOnceWith('program');
  expect(link.send.mock.calls.map(([m])=>m instanceof Uint8Array?m.byteLength:m)).toEqual([
    {type:'program.list'},{type:'program.install',release:target},256*1024,3,
    {type:'program.commit',id:target.id,version:target.version},{type:'program.list'},
  ]);
  expect(job.report).toHaveBeenCalledWith({step:'upload',fraction:packetSize/target.size});
  expect(job.report).toHaveBeenLastCalledWith({step:'verify'});
  expect(job.submitted).toHaveBeenCalledOnce();
  expect(link.disconnect).toHaveBeenCalledOnce();
  expect(link.pending()).toBe(0);
});

test('a wrong acknowledgement aborts the upload before commit',async()=>{
  const link=script([listed,{type:'program',state:'receiving'},{type:'program',state:'progress',bytes:42}]);
  const job=upload();
  await expect(run(inspectPrograms(Effect.succeed(link),job))).rejects.toThrow('接收进度不匹配');
  expect(link.send).toHaveBeenCalledTimes(3);
  expect(job.submitted).not.toHaveBeenCalled();
  expect(link.disconnect).toHaveBeenCalledOnce();
  expect(link.pending()).toBe(0);
});

test('Agent update credentials never imply permission to manage programs',async()=>{
  const link=script([],{programSigner:undefined,agent:{arch:'amd64',version:'1.0.0',managed:true,signer:base.signer}});
  await expect(run(inspectPrograms(Effect.succeed(link)))).rejects.toThrow('programPublicKey');
  expect(link.send).not.toHaveBeenCalled();
  expect(link.disconnect).toHaveBeenCalledOnce();
});

test('revalidates signer and installed versions after confirmation before any write',async()=>{
  for(const link of [script([listed],{programSigner:'0'.repeat(32)}),script([{...listed,items:[]}])]){
    await expect(run(inspectPrograms(Effect.succeed(link),upload()))).rejects.toThrow('发生变化');
    expect(link.send).toHaveBeenCalledExactlyOnceWith({type:'program.list'});
    expect(link.disconnect).toHaveBeenCalledOnce();
  }
});

test.each([true,false])('rollback requires a read-back with the requested version active (%s)',async ok=>{
  const items=inventory.items.map(item=>({...item,active:item.previous,previous:item.active}));
  const link=script([listed,{type:'program',state:'rolled_back'},ok?{...listed,items}:listed]);
  const item=inventory.items[1];
  const result=run(inspectPrograms(Effect.succeed(link),{
    before:inventory,change:{action:'rollback',item},report:vi.fn(),submitted:vi.fn(),
  }));
  if(ok)expect((await result).items).toEqual(items);
  else await expect(result).rejects.toThrow(unconfirmedProgram);
  expect(link.send.mock.calls).toEqual([[{type:'program.list'}],
    [{type:'program.rollback',id:item.id,version:item.version}],[{type:'program.list'}]]);
  expect(link.disconnect).toHaveBeenCalledOnce();
  expect(link.pending()).toBe(0);
});

test('a local file is sent in acknowledged chunks without reading it into one big buffer',async()=>{
  const installed={...inventory.items[0],...target,active:false};
  const link=script([listed,{type:'program',state:'receiving'},
    {type:'program',state:'progress',bytes:packetSize},{type:'program',state:'progress',bytes:target.size},
    {type:'program',state:'installed'},{...listed,items:[...inventory.items,installed]}]);
  const file=new File([new ArrayBuffer(target.size)],'signed.tar.gz');
  const readWhole=vi.spyOn(file,'arrayBuffer');
  const readChunk=vi.spyOn(file,'slice');
  await run(inspectPrograms(Effect.succeed(link),{...upload(),data:file}));
  expect(readWhole).not.toHaveBeenCalled();
  expect(readChunk.mock.calls).toEqual([[0,packetSize],[packetSize,target.size]]);
});

test('losing the selected version during install is never reported as success',async()=>{
  const installed={...inventory.items[0],...target,active:false};
  const link=script([listed,{type:'program',state:'receiving'},
    {type:'program',state:'progress',bytes:packetSize},{type:'program',state:'progress',bytes:target.size},
    {type:'program',state:'installed'},{...listed,items:[installed]}]);
  await expect(run(inspectPrograms(Effect.succeed(link),upload()))).rejects.toThrow(unconfirmedProgram);
  expect(link.disconnect).toHaveBeenCalledOnce();
});
