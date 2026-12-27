import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import type {DeviceModel} from '../api';
import {CatalogUpdates} from '../application/catalog';
import {deviceModel} from '../application/contracts';
import type {WorkspaceTransport} from '../core/http';
import {Notices} from '../core/notices';
import type {DraftRules} from '../core/revisions';
import {saveModel} from './catalog';
import {modelErrors, parseParameters, sameModel, type DeviceModelEntry, type ProtocolSchema} from './device-models';
import {isDamiao} from './damiao';

export interface ModelForm {draft: DeviceModel; parameters: string}

const format = (parameters: DeviceModel['parameters']) => JSON.stringify(parameters, null, 2);

export function newModelNameError(name: string, entries: DeviceModelEntry[]) {
  if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(name)) return '型号名称应为 1 至 64 个字母、数字、下划线、点或连字符';
  if (entries.some(item => item.definition.name === name)) return '此型号名称已存在';
}

export function blankModel(): ModelForm {
  return {
    draft: {
      name:'', protocol:'', command_mode:'torque', command_limit:NaN, reduction:NaN,
      torque_nm_at_limit:null, parameter_source:'', parameters:{},
    },
    parameters:'{}',
  };
}

export function protocolDefaults(schema: ProtocolSchema, blank: boolean): Partial<DeviceModel> {
  const {command_limit, torque_nm_at_limit, parameters} = schema.example;
  return {
    protocol:schema.id, command_mode:schema.command_mode,
    ...(blank ? {parameters:{}} : {parameters, command_limit, torque_nm_at_limit}),
  };
}

function withOutputShaft(draft: DeviceModel) {
  // The codec reports the output shaft directly. Newly authored models still
  // require a positive reduction in the shared legacy profile format.
  return isDamiao(draft) && !(Number.isFinite(draft.reduction) && draft.reduction > 0)
    ? {...draft, reduction:1} : draft;
}

export function patchModel(previous: ModelForm, fields: Partial<DeviceModel>): ModelForm {
  return {
    draft:withOutputShaft({...previous.draft, ...fields, name:previous.draft.name}),
    parameters:fields.parameters ? format(fields.parameters) : previous.parameters,
  };
}

// The text can be incomplete while the other fields still show the last
// parsed values. Replacing parameters through a field re-synchronizes both.
export function editParameters(draft: DeviceModel, parameters: string): ModelForm {
  const parsed = parseParameters(parameters);
  return {parameters, draft:parsed ? withOutputShaft({...draft, parameters:parsed}) : draft};
}

export function formErrors({draft, parameters}: ModelForm, schemas: ProtocolSchema[]) {
  return modelErrors(draft, schemas.find(s => s.id === draft.protocol), parameters);
}

// A cleared numeric input serializes as null. Restore the missing value
// without making an intermediate draft a valid server definition.
const cached = S.is(S.Struct({
  revision:S.NonEmptyString, parameters:S.String,
  draft:S.Struct({...deviceModel.fields, command_limit:S.NullOr(S.Finite), reduction:S.NullOr(S.Finite)}),
}));

export function modelRules(entry: DeviceModelEntry, schemas: ProtocolSchema[]):
  DraftRules<DeviceModelEntry, ModelForm, WorkspaceTransport | CatalogUpdates> {
  const {name} = entry.definition;
  return {
    value: ({definition}) => ({draft:definition, parameters:format(definition.parameters)}),
    same(left, right) {
      if (!sameModel(left.draft, right.draft)) return false;
      if (left.parameters === right.parameters) return true;
      const parsed = parseParameters(left.parameters);
      return !!parsed && sameModel(parsed, parseParameters(right.parameters));
    },
    decode(raw) {
      if (!cached(raw) || raw.draft.name !== name) return;
      const draft = {...raw.draft, command_limit:raw.draft.command_limit ?? NaN, reduction:raw.draft.reduction ?? NaN};
      return {revision:raw.revision, value:editParameters(draft, raw.parameters)};
    },
    encode: value => value,
    valid: value => value.draft.name === name && !Object.keys(formErrors(value, schemas)).length,
    readOnly:entry.read_only,
    explicitRetry:true,
    save: Effect.fn('Devices.saveModel')(function*(revision: string, value: ModelForm) {
      if (entry.read_only) return yield* Effect.fail(Error('内置型号只读'));
      if (value.draft.name !== name) return yield* Effect.fail(Error('型号名称不一致'));
      const error = Object.values(formErrors(value, schemas))[0];
      if (error) return yield* Effect.fail(Error(error));
      const saved = yield* saveModel(value.draft, revision);
      const updates = yield* CatalogUpdates;
      yield* updates.publish({type:'model', model:{...saved.definition, read_only:saved.read_only}});
      return saved;
    }),
  };
}

export const modelSaveFailed = (error: Error) => Effect.flatMap(Notices, notices =>
  notices.post('型号自动保存失败，草稿已保留：' + error.message, 'error'));
