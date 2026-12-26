import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import type {DeviceModel} from '../api';
import {deviceModel} from '../application/contracts';
import {contract, list} from '../core/contract';
import {exchange} from '../core/http';
import type {DeviceModelEntry, ModelDetails, ProtocolSchema} from './device-models';

const path = (name: string) => 'device-models/' + encodeURIComponent(name);
const id = S.NonEmptyString;
const entry = S.Struct({definition: deviceModel, revision: id, read_only: S.Boolean});
const modelResponse = contract<DeviceModelEntry>(entry, '设备型号响应无效');
const catalogResponse = contract<{models: DeviceModelEntry[]}>(S.Struct({models: list(entry)}), '设备目录响应无效');
const deletion = contract(S.Struct({deleted:S.Literal(true)}), '未确认型号删除');
const protocol = S.Struct({
  id, name: S.String, command_mode: S.String, command_unit: S.String, example: deviceModel,
  fields: list(S.Struct({
    key: id, label: S.String, kind: S.Literals(['integer', 'number', 'can_id', 'can_ids']), min: S.Finite,
    max:S.optional(S.Finite), exclusive_min:S.optional(S.Boolean), unit:S.optional(S.String), default:S.optional(S.Finite),
  })),
});
const protocolsResponse = contract<{protocols: ProtocolSchema[]}>(S.Struct({protocols: list(protocol)}), '协议定义响应无效');

const detailsResponse = contract<ModelDetails>(S.Struct({
  history_available: S.Boolean, usage_available: S.Boolean, deleted:S.optional(S.Boolean),
  history: list(S.Struct({definition: deviceModel, revision: id, is_current: S.Boolean})),
  usage: list(S.Struct({
    library: S.String, robot: S.String, version: S.String, proto_id: S.String, proto_name: S.String,
    proto_revision: S.String, is_current_proto: S.Boolean, model_revision: S.String,
    component: S.String, component_name: S.String,
    scenes: list(S.Struct({project: id, scene: id, instance: id})),
  })),
}), '型号详情响应无效');

const modelList = (request: ReturnType<typeof exchange>) =>
  request.pipe(Effect.flatMap(catalogResponse), Effect.map(result => result.models));

export const models = modelList(exchange('device-models'));
export const restoreBuiltins = modelList(exchange('device-models/restore-builtins', 'POST'));
export const protocols = exchange('device-protocols').pipe(
  Effect.flatMap(protocolsResponse), Effect.map(result => result.protocols),
);

export const details = (name: string) => Effect.flatMap(exchange(path(name) + '/details'), detailsResponse);

export function saveModel(definition: DeviceModel, revision: string | null) {
  return exchange(path(definition.name), 'PUT', {body: {revision, definition}}).pipe(
    Effect.flatMap(modelResponse),
    Effect.filterOrFail(saved => saved.definition.name === definition.name, () => Error('设备型号保存标识不一致')),
  );
}

export function deleteModel(entry: DeviceModelEntry) {
  return exchange(path(entry.definition.name), 'DELETE', {body: {revision: entry.revision}}).pipe(
    Effect.flatMap(deletion), Effect.asVoid,
  );
}
