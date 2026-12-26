import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import {expect, test, vi} from 'vitest';
import type {Definition, DeviceModel, ProgramSpec, RobotVariant} from '@/api';
import {catalogUpdatesLayer, type CatalogUpdates} from '@/application/catalog';
import {WorkspaceTransport} from '@/core/http';
import {StorageAccess} from '@/core/storage';
import {run} from '@/core/tasks';
import {
  changeProgram, configuredRobot, createVariant, patchVariant, programRules, removeVariant, RobotEdits,
  robotEditsLayer, variantRules,
} from '@/robots/editing';

const robot: Definition = {
  definition_id:'fixture', version:'1', instance_id:'one', can_buses:['can0'], serial_ports:[],
  programs:[], motors:[], imus:[], remotes:[],
};
const first: ProgramSpec = {
  id:'control', command:null, purpose:'control', execution:{kind:'native'}, critical:true, depends_on:[],
  interfaces:[], restart:{mode:'never'}, ready_file:null, startup_timeout_ms:3000,
};
const custom: RobotVariant = {id:'custom', revision:'r1', prototype:'Custom.proto', visual:null,
  spec:{name:'自定义', colors:{}, motors:{}, programs:[first]}};
const programs = programRules('fixture:1', 'custom', robot);
const assembly = variantRules('fixture:1', 'custom');
const modified = [{...first, critical:false}];

function fixture() {
  const send = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({message:'unexpected'}, {status:400}));
  const storage = {getItem:vi.fn(), setItem:vi.fn(), removeItem:vi.fn()};
  const execute = <A, E>(task: Effect.Effect<A, E, RobotEdits | WorkspaceTransport | StorageAccess | CatalogUpdates>) =>
    run(task.pipe(Effect.provide(catalogUpdatesLayer), Effect.provide(robotEditsLayer), Effect.provideService(WorkspaceTransport, {send}),
      Effect.provideService(StorageAccess, {device:() => storage, tab:() => storage})));
  return {execute, send, storage, body:(index:number) => JSON.parse(String(send.mock.calls[index][1]?.body))};
}

test('a pending program write holds its PROTO until the assembly can use its revision and program list', async () => {
  const {execute, send, body} = fixture();
  const started = Deferred.makeUnsafe<void>();
  let finish!: (response: Response) => void;
  send.mockImplementationOnce(() => {
    Deferred.doneUnsafe(started, Effect.void);
    return new Promise<Response>(resolve => { finish = resolve; });
  }).mockResolvedValueOnce(Response.json({...custom, revision:'r3', spec:{...custom.spec, programs:modified}}));
  await execute(Effect.gen(function*() {
    const write = yield* Effect.forkChild(programs.save('r1', modified));
    yield* Deferred.await(started);
    const next = yield* Effect.forkChild(assembly.save('r1', {...custom.spec, name:'new'}), {startImmediately:true});
    expect(send).toHaveBeenCalledOnce();
    finish(Response.json({revision:'r2', programs:modified}));
    yield* Fiber.join(write);
    yield* Fiber.join(next);
  }));
  expect(send).toHaveBeenCalledTimes(2);
  expect(body(1)).toMatchObject({revision:'r2', spec:{name:'new', programs:modified}});
});

test('only confirmed changes to the opposite part advance a precondition', async () => {
  const {execute, send, body} = fixture();
  send.mockResolvedValueOnce(Response.json({...custom, revision:'r2'}))
    .mockResolvedValueOnce(Response.json({...custom, revision:'r3'}))
    .mockResolvedValueOnce(Response.json({revision:'r4', programs:modified}))
    .mockResolvedValueOnce(Response.json({message:'conflict'}, {status:409}))
    .mockResolvedValueOnce(Response.json({message:'conflict'}, {status:409}));
  await execute(Effect.gen(function*() {
    yield* assembly.save('r1', custom.spec);
    yield* assembly.save('r2', custom.spec);
    yield* programs.save('r1', modified);
    yield* Effect.flip(programs.save('r1', [first]));
    yield* Effect.flip(assembly.save('unrelated', custom.spec));
  }));
  expect(body(2).revision).toBe('r3');
  expect(body(3).revision).toBe('r1');
  expect(body(4).revision).toBe('unrelated');
});

test('a rejected write cannot authorize a later commit and unrelated variants have independent histories', async () => {
  const {execute, send, body} = fixture();
  send.mockResolvedValueOnce(Response.json({message:'conflict'}, {status:409}))
    .mockResolvedValueOnce(Response.json({...custom, revision:'r2'}))
    .mockResolvedValueOnce(Response.json({revision:'other', programs:modified}));
  await execute(Effect.gen(function*() {
    yield* Effect.flip(programs.save('r1', modified));
    yield* assembly.save('r1', custom.spec);
    yield* programRules('fixture:1', 'other', robot).save('r1', modified);
  }));
  expect(body(1)).toEqual({revision:'r1', spec:custom.spec});
  expect(body(2).revision).toBe('r1');
});

test('default, stale or unsaved variants cannot be deleted, and no failed operation clears a draft', async () => {
  const {execute, send, storage} = fixture();
  const selection = {selected:custom, dirty:false, busy:false};
  send.mockResolvedValueOnce(Response.json({revision:'r2', programs:modified}));
  await execute(Effect.gen(function*() {
    yield* Effect.flip(variantRules('fixture:1', 'default').save('r1', custom.spec));
    yield* Effect.flip(removeVariant('fixture:1', {...selection, selected:{...custom, id:'default'}}, 'local'));
    yield* Effect.flip(removeVariant('fixture:1', {...selection, dirty:true}, 'local'));
    yield* Effect.flip(createVariant('fixture:1', {...selection, busy:true}, custom.spec));
    yield* Effect.flip(createVariant('fixture:1', selection, {...custom.spec, name:'  '}));
    yield* programs.save('r1', modified);
    yield* Effect.flip(removeVariant('fixture:1', selection, 'local'));
  }));
  expect(send).toHaveBeenCalledOnce();
  expect(storage.removeItem).not.toHaveBeenCalled();
});

test('incomplete programs stay editable, renames preserve dependencies and saved identifiers stay fixed', async () => {
  const {execute, send} = fixture();
  const saved = {revision:'r1', programs:[first]};
  const draft = changeProgram(saved.programs, saved, {type:'name', name:'vision', rename:null});
  expect(programs.valid(draft)).toBe(false);
  expect(changeProgram(draft, saved, {type:'name', name:'other', rename:'control'})).toBe(draft);
  expect(changeProgram(draft, saved, {type:'name', name:'control', rename:'vision'})).toBe(draft);
  const withDependency = [{...first, depends_on:['vision']}, draft[1]];
  const renamed = changeProgram(withDependency, saved, {type:'name', name:'camera', rename:'vision'});
  expect(renamed[0].depends_on).toEqual(['camera']);
  expect(renamed[0].command).toBeNull();
  await expect(execute(programs.save('r1', renamed))).rejects.toMatchObject({_tag:'EditRejected'});
  expect(send).not.toHaveBeenCalled();
});

test('freezes each custom motor definition once and derives the visible interfaces from the draft', () => {
  const model: DeviceModel = {name:'drive', protocol:'test', command_mode:'torque', command_limit:1, reduction:42,
    torque_nm_at_limit:null, parameter_source:'fixture', parameters:{}, read_only:false};
  const spec = patchVariant(custom.spec, {motors:{wheel:'drive'}}, [model]);
  const next = patchVariant(spec, {motors:{wheel:'drive'}}, [{...model, reduction:44}]);
  expect(next.device_models).toMatchObject([{name:'drive', reduction:42}]);
  expect(next.device_models?.[0]).not.toHaveProperty('read_only');
  expect(custom.spec.device_models).toBeUndefined();
  const definition = configuredRobot({...robot, motors:[
    {name:'wheel', bus:'can0', id:1, model:'old', joint:'left'},
    {name:'other', bus:'can0', id:2, model:'old', joint:'right'},
  ]}, custom, {...next, removed_components:['motor:other']});
  expect(definition.motors).toMatchObject([{name:'wheel', model:'drive'}]);
});
