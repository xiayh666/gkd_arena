import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {CatalogUpdates, type CatalogChange} from '@/application/catalog';
import {isConflict, WorkspaceTransport} from '@/core/http';
import {Notices, noticesLayer} from '@/core/notices';
import type {DeviceModelEntry, ProtocolSchema} from '@/devices/device-models';
import {blankModel, editParameters, formErrors, modelRules, modelSaveFailed, newModelNameError, patchModel, protocolDefaults} from '@/devices/editing';

const entry: DeviceModelEntry = {
  definition:{
    name:'Custom', protocol:'test', command_mode:'velocity', command_limit:10, reduction:2,
    torque_nm_at_limit:null, parameter_source:'test', parameters:{address:32},
  },
  revision:'r1', read_only:false,
};
const protocol: ProtocolSchema = {
  id:'test', name:'测试', command_mode:'velocity', command_unit:'rad/s', example:entry.definition,
  fields:[{key:'address', kind:'can_id', min:1, max:2047, label:'地址'}],
};
const rules = modelRules(entry, [protocol]);
const form = rules.value(entry);

test('new model names respect the existing directory and identifier limits', () => {
  expect(newModelNameError('Custom', [entry])).toContain('已存在');
  for (const name of ['', 'with spaces', 'a/b', 'x'.repeat(65)]) expect(newModelNameError(name, [])).toBeTruthy();
  expect(newModelNameError('other.1_2-3', [entry])).toBeUndefined();
});

test('a new model starts blank while an existing model switches to the protocol template in one edit', () => {
  const blank = patchModel(blankModel(), protocolDefaults(protocol, true));
  expect(blank.draft).toMatchObject({command_mode:'velocity', command_limit:NaN, parameters:{}});
  expect(formErrors(blank, [protocol])).toHaveProperty('address');
  const switched = patchModel(form, protocolDefaults({...protocol, id:'other', example:{
    ...protocol.example, command_limit:20, parameters:{address:64},
  }}, false));
  expect(switched.draft).toMatchObject({name:'Custom', protocol:'other', command_limit:20, parameters:{address:64}});
  expect(JSON.parse(switched.parameters)).toEqual({address:64});
  expect(rules.valid(switched)).toBe(false);
});

test('incomplete JSON and cleared numbers survive storage, but unrelated or malformed drafts do not', () => {
  const incomplete = patchModel(editParameters(form.draft, '{'), {reduction:NaN});
  const raw = JSON.parse(JSON.stringify({...rules.encode(incomplete), revision:'r0'}));
  expect(raw.draft.reduction).toBeNull();
  const restored = rules.decode(raw)!;
  expect(restored).toEqual({revision:'r0', value:incomplete});
  expect(restored.value.draft.parameters).toEqual({address:32});
  expect(rules.valid(restored.value)).toBe(false);
  expect(rules.decode({...raw, draft:{...raw.draft, name:'Other'}})).toBeUndefined();
  expect(rules.decode({...raw, draft:{...raw.draft, command_limit:'bad'}})).toBeUndefined();
  expect(rules.decode({...raw, revision:''})).toBeUndefined();
});

test('formatting does not dirty a model, and a field edit repairs invalid JSON without changing identity', () => {
  expect(rules.same!(editParameters(form.draft, '{"address":32}'), form)).toBe(true);
  for (const text of ['[1]', '{', 'null', '{"address":0}']) {
    const invalid = editParameters(form.draft, text);
    expect(rules.same!(invalid, form)).toBe(false);
    expect(rules.valid(invalid)).toBe(false);
    const repaired = patchModel(invalid, {name:'Other', parameters:{address:64}});
    expect(rules.valid(repaired)).toBe(true);
    expect(repaired.draft.name).toBe(entry.definition.name);
    expect(JSON.parse(repaired.parameters)).toEqual({address:64});
  }
});

function fixture() {
  const send = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({message:'unexpected'}, {status:400}));
  const published: CatalogChange[] = [];
  const run = <A, E>(task: Effect.Effect<A, E, WorkspaceTransport | CatalogUpdates | Notices>) =>
    Effect.runPromise(task.pipe(
      Effect.provideService(WorkspaceTransport, {send}),
      Effect.provideService(CatalogUpdates, {
        publish:change => Effect.sync(() => { published.push(change); }),
        listen:() => Effect.void,
      }),
      Effect.provide(noticesLayer),
    ));
  return {run, send, published};
}

test('a direct write cannot bypass read-only, name, JSON or protocol checks', async () => {
  const {run, send, published} = fixture();
  const builtin = modelRules({...entry, read_only:true}, [protocol]);
  await run(Effect.flip(builtin.save('r1', form)));
  await run(Effect.flip(rules.save('r1', {...form, draft:{...entry.definition, name:'Other'}})));
  await run(Effect.flip(rules.save('r1', editParameters(form.draft, '{'))));
  await run(Effect.flip(rules.save('r1', {...form, parameters:'{"address":64}'})));
  await run(Effect.flip(rules.save('r1', editParameters(form.draft, '{"address":2048}'))));
  expect(send).not.toHaveBeenCalled();
  expect(published).toEqual([]);
});

test('a conflict retains its status for explicit retry and only a matching receipt reaches the catalog', async () => {
  const {run, send, published} = fixture();
  const changed = patchModel(form, {reduction:3});
  const saved = {...entry, revision:'r3', definition:{...changed.draft, parameter_source:'normalized'}};
  send.mockResolvedValueOnce(Response.json({message:'conflict'}, {status:409}))
    .mockResolvedValueOnce(Response.json({...saved, definition:{...saved.definition, name:'Other'}}))
    .mockResolvedValueOnce(Response.json(saved));
  const notices = await run(Effect.gen(function*() {
    const conflict = yield* Effect.flip(rules.save('r1', changed));
    expect(isConflict(conflict)).toBe(true);
    expect(rules.explicitRetry).toBe(true);
    yield* modelSaveFailed(conflict);
    return yield* (yield* Notices).snapshot;
  }));
  expect(notices).toMatchObject([{severity:'error', message:expect.stringMatching(/草稿已保留.*conflict/)}]);
  await run(Effect.flip(rules.save('r2', changed)));
  expect(published).toEqual([]);
  expect(await run(rules.save('r2', changed))).toEqual(saved);
  const [path, init] = send.mock.calls[2];
  expect(path).toBe('/api/v1/device-models/Custom');
  expect(init?.method).toBe('PUT');
  expect(JSON.parse(String(init?.body))).toEqual({revision:'r2', definition:changed.draft});
  expect(published).toEqual([{type:'model', model:{...saved.definition, read_only:false}}]);
});
