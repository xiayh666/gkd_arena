import * as Context from 'effect/Context';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';
import type {Definition, DeviceModel, ProgramDocument, ProgramSpec, RobotVariant, RobotVariantSpec} from '../api';
import {robotChanged, type CatalogUpdates} from '../application/catalog';
import type {WorkspaceTransport} from '../core/http';
import type {DraftRules} from '../core/revisions';
import {StorageAccess} from '../core/storage';
import {attempt} from '../core/tasks';
import {driveFromConfig, isDamiao, isDriveOverride} from '../devices/damiao';
import {invalidMotorProtocol} from '../devices/motor-joints';
import {programValidation, validProgramId} from './program-validation';
import {isProgramDraft, isVariantDraft, programRepository, variantRepository} from './repository';
import {resolveInterfaceDefinition} from './robot-interfaces';

export class EditRejected extends Data.TaggedError('EditRejected')<{message: string}> {}

type Part = 'programs' | 'assembly';
interface Receipt {
  part: Part;
  previous: Set<string>;
  revision: string;
  programs?: ProgramSpec[];
}

// The PROTO and its program list have one server revision. Only advance a
// precondition across our own acknowledged writes to the *other* part.
// Same-part changes and unknown revisions retain the original precondition.
const makeEdits = Effect.sync(() => {
  const slots = new Map<string, {lock: Semaphore.Semaphore; latest?: Receipt}>();
  function slot(key: string, id: string) {
    const identity = JSON.stringify([key, id]);
    let entry = slots.get(identity);
    if (!entry) {
      entry = {lock:Semaphore.makeUnsafe(1)};
      slots.set(identity, entry);
    }
    return entry;
  }

  function edit<D extends {revision: string}>(
    key: string, id: string, part: Part, revision: string,
    send: (revision: string, last?: Receipt) => Effect.Effect<D, Error, WorkspaceTransport>,
    programs: (result: D) => ProgramSpec[] | undefined,
  ) {
    const owner = slot(key, id);
    return owner.lock.withPermits(1)(Effect.gen(function*() {
      const last = owner.latest;
      const advance = last && last.part !== part && last.previous.has(revision);
      const expected = advance ? last.revision : revision;
      const result = yield* send(expected, last?.revision === expected ? last : undefined);
      const previous = last?.part === part && last.revision === expected ? last.previous : new Set<string>();
      previous.add(expected);
      owner.latest = {part, previous, revision:result.revision, programs:programs(result)};
      return result;
    }));
  }

  const programs = (key: string, id: string, revision: string, value: ProgramSpec[]) =>
    edit(key, id, 'programs', revision,
      expected => programRepository(key, id).save(expected, value), saved => saved.programs);

  const assembly = (key: string, id: string, revision: string, spec: RobotVariantSpec) =>
    edit(key, id, 'assembly', revision, (expected, latest) => {
      // A changed draft can still contain the program list from the render
      // before the previous commit. Only the program editor owns that field.
      const next = latest ? {...spec, programs:latest.programs} : spec;
      return variantRepository(key).save(id, expected, next);
    }, saved => saved.spec.programs);

  const remove = (key: string, selected: RobotVariant) => {
    const owner = slot(key, selected.id);
    return owner.lock.withPermits(1)(Effect.gen(function*() {
      // Never silently promote the revision used to authorize a deletion.
      if (owner.latest && owner.latest.previous.has(selected.revision) && owner.latest.revision !== selected.revision)
        return yield* Effect.fail(new EditRejected({message:'配置已更新，请重新载入后再删除。'}));
      yield* variantRepository(key).remove(selected);
      owner.latest = undefined;
    }));
  };
  return {programs, assembly, remove};
});

export class RobotEdits extends Context.Service<RobotEdits, Effect.Success<typeof makeEdits>>()('arena/RobotEdits') {}
export const robotEditsLayer = Layer.effect(RobotEdits, makeEdits);

type Rules<D extends {revision:string}, A> = DraftRules<D, A, RobotEdits | WorkspaceTransport | CatalogUpdates>;

export function programRules(key: string, id: string, definition: Definition): Rules<ProgramDocument, ProgramSpec[]> {
  return {
    value: doc => doc.programs,
    decode: raw => isProgramDraft(raw) ? {revision:raw.revision, value:raw.programs} : undefined,
    encode: programs => ({programs}),
    valid: programs => !programValidation(programs, definition),
    delay:500,
    save: Effect.fn('Robots.savePrograms')(function*(revision: string, programs: ProgramSpec[]) {
      const invalid = programValidation(programs, definition);
      if (invalid) return yield* Effect.fail(new EditRejected({message:invalid}));
      return yield* Effect.tap((yield* RobotEdits).programs(key, id, revision, programs), () => robotChanged);
    }),
  };
}

export function validVariantName(name: string) {
  const length = [...name.trim()].length;
  return length > 0 && length <= 64;
}

// A previously assembled motor keeps its saved model, even after a library
// update or removal. A model added in this edit is frozen by patchVariant.
export function variantModels(spec: RobotVariantSpec | null, models: DeviceModel[]) {
  const frozen = spec?.device_models ?? [];
  if (!frozen.length) return models;
  const result = new Map(models.map(model => [model.name, model]));
  for (const model of frozen) result.set(model.name, model);
  return [...result.values()];
}

export function variantIssue(spec: RobotVariantSpec, models: DeviceModel[]) {
  if (!validVariantName(spec.name)) return '请输入有效的 PROTO 名称。';
  const available = variantModels(spec, models);
  for (const [name, settings] of Object.entries(spec.motor_drives ?? {})) {
    const model = available.find(m => m.name === spec.motors[name]);
    if (!isDriveOverride(settings) || !Object.hasOwn(spec.motors, name)
        || spec.removed_components?.includes('motor:' + name) || (model && !isDamiao(model)))
      return '请检查电机 ' + name + ' 的仿真驱动参数。';
  }
  for (const {motor} of Object.values(spec.entries ?? {})) {
    if (motor && invalidMotorProtocol(motor, available)) return '请检查电机 ' + motor.name + ' 的协议和仿真参数。';
  }
}

export function variantRules(key: string, id: string, models: DeviceModel[] = []): Rules<RobotVariant, RobotVariantSpec> {
  return {
    value: variant => variant.spec,
    decode: raw => isVariantDraft(raw) ? {revision:raw.revision, value:raw.spec} : undefined,
    encode: spec => ({spec}),
    valid: spec => !variantIssue(spec, models),
    readOnly:id === 'default',
    save: Effect.fn('Robots.saveAssembly')(function*(revision: string, spec: RobotVariantSpec) {
      const message = variantIssue(spec, models);
      if (message) return yield* Effect.fail(new EditRejected({message}));
      return yield* Effect.tap((yield* RobotEdits).assembly(key, id, revision, spec), () => robotChanged);
    }),
  };
}

export function validNewProgram(draft: ProgramSpec[], name: string, rename: string | null) {
  return validProgramId(name) && !draft.some(p => p.id === name && p.id !== rename);
}

type Change =
  | {type: 'name'; name: string; rename: string | null}
  | {type: 'remove'; id: string}
  | {type: 'customize'; id: string}
  | {type: 'properties'; value: ProgramSpec};

export function changeProgram(draft: ProgramSpec[], saved: ProgramDocument, change: Change): ProgramSpec[] {
  if (change.type === 'remove') return draft.filter(p => p.id !== change.id);
  if (change.type === 'properties') return draft.map(p => p.id === change.value.id ? change.value : p);
  if (change.type === 'customize') return draft.map(p => p.id === change.id && p.command === null && !p.native_launch
    ? {...p, command:['']} : p);
  const {name, rename} = change;
  if (!validNewProgram(draft, name, rename)) return draft;
  if (!rename) return [...draft, {
    id:name, purpose:'other', execution:{kind:'native'}, command:[''], interfaces:[], depends_on:[],
    critical:false, restart:{mode:'never'}, ready_file:null, startup_timeout_ms:3000,
  }];
  if (saved.programs.some(p => p.id === rename) || !draft.some(p => p.id === rename)) return draft;
  return draft.map(p => ({...p, id:p.id === rename ? name : p.id,
    depends_on:p.depends_on.map(id => id === rename ? name : id)}));
}

export function patchVariant(previous: RobotVariantSpec, value: Partial<RobotVariantSpec>, models: DeviceModel[]) {
  const next = {...previous, ...value};
  if (value.motors || value.entries) {
    const names = new Set([...Object.values(next.motors),
      ...Object.values(next.entries ?? {}).flatMap(entry => entry.motor ? [entry.motor.model] : [])]);
    const frozen = [...(next.device_models ?? [])];
    for (const name of names) {
      const model = models.find(m => m.name === name && m.read_only === false);
      if (model && !frozen.some(m => m.name === name)) {
        const {read_only: _, ...definition} = model;
        frozen.push(definition);
      }
    }
    if (frozen.length) next.device_models = frozen;
  }
  if (next.motor_drives && (value.motors || value.removed_components || value.motor_drives)) {
    const available = variantModels(next, models);
    const overrides = {...next.motor_drives};
    for (const name of Object.keys(overrides)) {
      const model = available.find(m => m.name === next.motors[name]);
      if (!Object.hasOwn(next.motors, name) || next.removed_components?.includes('motor:' + name) || (model && !isDamiao(model)))
        delete overrides[name];
    }
    if (Object.keys(overrides).length) next.motor_drives = overrides;
    else delete next.motor_drives;
  }
  return next;
}

export function configuredRobot(definition: Definition, selected: RobotVariant | undefined, draft: RobotVariantSpec | null, models:DeviceModel[] = []) {
  const removed = new Set(draft?.removed_components);
  const available = variantModels(draft, models);
  return resolveInterfaceDefinition({
    ...definition, programs:draft?.programs ?? definition.programs,
    visual:selected?.visual ? {...definition.visual, ...selected.visual} : definition.visual,
    motors:definition.motors.filter(m => !removed.has('motor:' + m.name)).map(m => {
      const model = draft?.motors[m.name] || m.model;
      const motor = {...m, model};
      const next = available.find(item => item.name === model);
      if (next && !isDamiao(next)) delete motor.drive;
      else if (draft?.motor_drives && Object.hasOwn(draft.motor_drives, m.name))
        motor.drive = driveFromConfig(draft.motor_drives[m.name]);
      else if (model !== m.model && !motor.drive && isDamiao(next))
        motor.drive = {control_mode:'velocity'};
      return motor;
    }),
    imus:definition.imus.filter(m => !removed.has('imu:' + m.name)),
    remotes:definition.remotes.filter(m => !removed.has('remote:' + m.name)),
  }, draft);
}

interface Selection {
  selected?: RobotVariant;
  dirty: boolean;
  busy: boolean;
}
export function canLeaveVariant({selected, dirty, busy}: Selection) {
  return !!selected && !dirty && !busy;
}
const pending = () => Effect.fail(new EditRejected({message:'当前 PROTO 有待保存的修改'}));

export const createVariant = Effect.fn('Robots.createVariant')(function*(
  key: string, selection: Selection, spec: RobotVariantSpec, models: DeviceModel[] = [],
) {
  if (!canLeaveVariant(selection)) return yield* pending();
  const message = variantIssue(spec, models);
  if (message) return yield* Effect.fail(new EditRejected({message}));
  const id = yield* attempt(() => 'variant-' + crypto.randomUUID());
  return yield* Effect.tap(variantRepository(key).save(id, null, {...spec, name:spec.name.trim()}), () => robotChanged);
});

export const removeVariant = Effect.fn('Robots.removeVariant')(function*(
  key: string, selection: Selection, cacheKey: string,
) {
  if (!selection.selected || !canLeaveVariant(selection)) return yield* pending();
  yield* (yield* RobotEdits).remove(key, selection.selected);
  yield* robotChanged;
  const storage = yield* StorageAccess;
  yield* Effect.ignore(attempt(() => storage.device().removeItem(cacheKey)));
});
