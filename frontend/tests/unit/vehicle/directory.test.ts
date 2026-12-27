import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import {expect, test, vi} from 'vitest';
import {DeviceDirectory, DirectoryHost, directoryLayer, type DirectoryPorts} from '@/vehicle/directory';
import type {Nuc} from '@/vehicle/registry';
import {debugSources} from '@/vehicle/sources';
import type {Definition} from '@/api';

const device:Nuc = {id:'a', name:'Fixture', host:'fixture.invalid', port:17904, user:'robot', revision:'1'};
const robot = 'heavy:1';

test('device loss cannot redirect an explicit selection, and revision or account changes retire the old scope',()=>{
  const registry={scope:'first', devices:[device], bindings:new Map([[robot,device.id]])};
  const definitions=[{definition_id:'heavy',version:'1'},{definition_id:'infantry',version:'1'}] as Definition[];
  const selected=debugSources('project',definitions,registry,[],robot,'nuc:'+robot);
  expect(selected.sourceMatches).toBe(true);
  const changed=debugSources('project',definitions,{...registry,devices:[{...device,revision:'2'}]},[],robot,'nuc:'+robot);
  expect(changed.sshScope).not.toEqual(selected.sshScope);
  expect(changed.scope).not.toEqual(selected.scope);
  const account=debugSources('project',definitions,{...registry,scope:'second'},[],robot,'nuc:'+robot);
  expect(account.scope).not.toEqual(selected.scope);
  const lost=debugSources('project',definitions,{...registry,bindings:new Map([['infantry:1',device.id]])},[],robot,'nuc:'+robot);
  expect(lost.ssh).toBeUndefined();
  expect(lost.source).toBeUndefined();
  expect(lost.sourceMatches).toBe(false);
});
function fixture(custom: Partial<DirectoryPorts> = {}) {
  let refresh: (() => void) | undefined;
  let readable = true;
  const entries = new Map([[device.id, device]]);
  const bindings = new Map([[robot,device.id]]);
  const save = vi.fn((entry:Nuc) => Effect.sync(() => {
    const next = {...entry, revision:'2'};
    entries.set(next.id,next);
    refresh?.();
    return next;
  }));
  const remove = vi.fn((entry:Nuc) => Effect.sync(() => { entries.delete(entry.id); refresh?.(); }));
  const host:DirectoryPorts = {
    list:Effect.suspend(() => readable ? Effect.succeed([...entries.values()]) : Effect.fail(Error('storage unavailable'))),
    bindings:Effect.sync(() => new Map(bindings)),
    bind:(robot, id) => Effect.sync(() => {bindings.set(robot,id); refresh?.();}),
    watch:notify => Effect.acquireRelease(
      Effect.sync(() => {refresh = notify;}), () => Effect.sync(() => {refresh = undefined;}),
    ),
    save, remove, ...custom,
  };
  const layer = Layer.provide(directoryLayer, Layer.succeed(DirectoryHost, host));
  return {
    run:(action:Effect.Effect<void,never,DeviceDirectory>) => Effect.runPromise(Effect.provide(action, layer)),
    readable:(enabled:boolean) => {readable = enabled; refresh?.();},
    watching:() => !!refresh, save, remove, entries,
  };
}

test('the directory owns validation, immediate binding after save and stale revision rejection',async()=>{
  const f = fixture();
  await f.run(Effect.gen(function*() {
    const directory = yield* DeviceDirectory;
    const duplicate = yield* Effect.result(directory.save({...device,id:'b',name:' Fixture '},''));
    expect(duplicate).toMatchObject({_tag:'Failure',failure:{operation:'save'}});
    expect(f.save).not.toHaveBeenCalled();
    const saved = yield* Effect.orDie(directory.save({...device,id:'b',name:' New '},''));
    expect(saved.name).toBe('New');
    yield* directory.bind(robot, saved.id);
    expect((yield* directory.snapshot).bindings.get(robot)).toBe('b');
    yield* Effect.orDie(directory.save({...device,name:'Changed'},'',device));
    const stale = yield* Effect.result(directory.remove(device));
    expect(stale).toMatchObject({_tag:'Failure',failure:{operation:'remove',message:expect.stringContaining('更改')}});
    expect(f.remove).not.toHaveBeenCalled();
    yield* Effect.orDie(directory.remove(saved));
    expect((yield* directory.snapshot).devices.map(d=>d.name)).toEqual(['Changed']);
  }));
  expect(f.watching()).toBe(false);
});

test('failed refresh retires old bindings until a fresh scoped read succeeds',async()=>{
  const f = fixture();
  await f.run(Effect.gen(function*() {
    const directory = yield* DeviceDirectory;
    f.readable(false);
    const failed = yield* directory.snapshot;
    expect(failed.devices).toEqual([]);
    expect(failed.bindings.size).toBe(0);
    expect(failed.error?.operation).toBe('list');
    f.entries.set(device.id,{...device,revision:'new'});
    f.readable(true);
    const recovered = yield* directory.snapshot;
    expect(recovered.devices[0].revision).toBe('new');
    expect(recovered.bindings.get(robot)).toBe(device.id);
    expect(recovered.error).toBeUndefined();
  }));
});

test('a pending device write excludes a second command and is interrupted on owner disposal',async()=>{
  const release = vi.fn();
  const save = vi.fn(() => Effect.ensuring(Effect.never, Effect.sync(release)));
  const f = fixture({save});
  await f.run(Effect.gen(function*() {
    const directory = yield* DeviceDirectory;
    yield* Effect.forkChild(directory.save(device,'',device), {startImmediately:true});
    const duplicate = yield* Effect.forkChild(directory.remove(device), {startImmediately:true});
    expect((yield* Fiber.await(duplicate))._tag).toBe('Failure');
    expect((yield* directory.snapshot).writing).toBe('save');
    expect(save).toHaveBeenCalledOnce();
    expect(f.remove).not.toHaveBeenCalled();
  }));
  expect(release).toHaveBeenCalledOnce();
  expect(f.watching()).toBe(false);
});

test('a simulated instance with its own CAN map never replaces a vehicle or recording source',()=>{
  const real={definition_id:'heavy',version:'1',motors:[{feedback:{master_id:17}}]} as Definition;
  const virtual={...real,motors:[{feedback:{master_id:23}}]} as Definition;
  const registry={scope:'first', devices:[device], bindings:new Map([[robot,device.id]])};
  const scene=[{id:'demo',definition:virtual}] as Parameters<typeof debugSources>[3];
  for(const source of ['nuc:'+robot,'file:'+robot]){
    const before=debugSources('project',[real],registry,[],robot,source);
    const during=debugSources('project',[real],registry,scene,robot,source);
    expect(during.scope).toBe(before.scope);
    expect(during.robot).toBe(real);
  }
  expect(debugSources('project',[real],registry,scene,robot,'sim:demo').robot).toBe(virtual);
});
