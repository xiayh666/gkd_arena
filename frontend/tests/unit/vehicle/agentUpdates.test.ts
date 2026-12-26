import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import {TestClock} from 'effect/testing';
import {expect, test, vi} from 'vitest';
import {AgentUpdateHost, AgentUpdates, agentUpdatesLayer, type UpdatePorts, uncertain} from '@/vehicle/agentUpdates';
import type {Offer, UpdateStatus} from '@/vehicle/agentUpdate';

const info = {arch:'amd64', managed:true, signer:'fixture', version:'1.0.0'};
const release = {arch:'amd64', signer:'fixture', version:'1.1.0', size:3, sha256:'fixture', signature:'fixture'};
const offer:Offer = {info, release, available:true, notice:''};
const installed:Offer = {info:{...info, version:release.version}, release, notice:'verified'};
type Device = NonNullable<UpdatePorts['device']>;

function fixture(install: Device['install'], localFile = false) {
  const events = new EventTarget();
  const device = {localFile, check:vi.fn(() => Effect.succeed(offer)), install:vi.fn(install)};
  const host:UpdatePorts = {events, device, installer:vi.fn()};
  const layer = Layer.provide(agentUpdatesLayer, Layer.succeed(AgentUpdateHost, host));
  const run = (action:Effect.Effect<void, never, AgentUpdates>) =>
    Effect.runPromise(action.pipe(Effect.provide(layer), Effect.provide(TestClock.layer())));
  return {run, events, ...device};
}

test.each([false,true])('a page exit cannot replay an install or lose its submission boundary (%s)',async submitted=>{
  let late!: (status:UpdateStatus) => void;
  const cleanup = vi.fn();
  const f = fixture((_, progress) => Effect.gen(function*() {
    late = progress;
    progress({step:'commit', submitted});
    return yield* Effect.ensuring(Effect.never, Effect.sync(cleanup));
  }));
  await f.run(Effect.gen(function*(){
    const updates=yield* AgentUpdates;
    yield* updates.install();
    expect(f.install).not.toHaveBeenCalled();
    yield* updates.check();
    const task=yield* Effect.forkChild(updates.install(), {startImmediately:true});
    yield* updates.check();
    yield* updates.install();
    expect(f.check).toHaveBeenCalledOnce();
    expect(f.install).toHaveBeenCalledOnce();
    f.events.dispatchEvent(new Event('pagehide'));
    yield* Fiber.join(task);
    f.events.dispatchEvent(new Event('pageshow'));
    late({step:'upload', fraction:1});
    const result=yield* updates.snapshot;
    expect(result.outcome).toBe(submitted?'unconfirmed':'cancelled');
    expect(result.error?.message).toBe(submitted?uncertain:undefined);
    expect(result.progress).toBeUndefined();
    expect(result.offer?.available).toBe(false);
    yield* updates.install();
    expect(f.install).toHaveBeenCalledOnce();
    expect(cleanup).toHaveBeenCalledOnce();
  }));
});

test('a synchronous page exit during startup still interrupts the operation',async()=>{
  const cleanup=vi.fn(), events=new Event('pagehide');
  const f=fixture((_, report)=>Effect.ensuring(Effect.gen(function*(){
    report({step:'upload', fraction:0});
    f.events.dispatchEvent(events);
    return yield* Effect.never;
  }), Effect.sync(cleanup)));
  await f.run(Effect.gen(function*(){
    const updates=yield* AgentUpdates;
    yield* updates.check();
    yield* updates.install();
    expect(cleanup).toHaveBeenCalledOnce();
    expect((yield* updates.snapshot).outcome).toBe('cancelled');
  }));
});

test.each(['verified','version','arch','signer','managed'])('activation waits for matching live identity (%s)',async kind=>{
  const observed={...installed.info!};
  if(kind==='managed') observed.managed=false;
  else if(kind==='arch'||kind==='signer'||kind==='version') observed[kind]='different';
  const f=fixture((_, report)=>Effect.gen(function*(){
    report({step:'verify'});
    yield* Effect.sleep(2500);
    return {...installed, info:observed};
  }));
  await f.run(Effect.gen(function*(){
    const updates=yield* AgentUpdates;
    yield* updates.check();
    const task=yield* Effect.forkChild(updates.install(), {startImmediately:true});
    yield* TestClock.adjust(2499);
    expect((yield* updates.snapshot).outcome).toBe('submitted');
    yield* TestClock.adjust(1);
    yield* Fiber.join(task);
    const result=yield* updates.snapshot;
    expect(result.progress).toBeUndefined();
    if (kind==='verified') expect(result).toMatchObject({outcome:'verified',offer:installed});
    else expect(result).toMatchObject({outcome:'unconfirmed',error:{kind:'version'}});
  }));
});

test('local updates consume one explicit selection and require a new check after failure',async()=>{
  const f=fixture(()=>Effect.fail(Error('bad file')),true);
  const file={name:'agent.bin', size:3} as File;
  await f.run(Effect.gen(function*(){
    const updates=yield* AgentUpdates;
    yield* updates.check();
    yield* updates.install();
    expect(f.install).not.toHaveBeenCalled();
    yield* updates.choose(file);
    expect((yield* updates.snapshot).fileName).toBe(file.name);
    yield* updates.install();
    expect(f.install).toHaveBeenCalledExactlyOnceWith(info,expect.any(Function),file);
    expect((yield* updates.snapshot).error).toMatchObject({kind:'transfer', message:'bad file'});
    yield* updates.choose(file);
    yield* updates.install();
    yield* updates.check();
    expect((yield* updates.snapshot).fileName).toBeUndefined();
    yield* updates.install();
    expect(f.install).toHaveBeenCalledOnce();
  }));
});
