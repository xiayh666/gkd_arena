import * as Effect from 'effect/Effect';
import {workspaceTask, type DeviceModel} from '../api';
import {exchange} from '../core/http';
import type {DeviceModelEntry, ModelDetails, ProtocolSchema} from './device-models';

const path = (name: string) => 'device-models/' + encodeURIComponent(name);

export function models(restore = false) {
  const source = restore ? 'device-models/restore-builtins' : 'device-models';
  return workspaceTask(Effect.flatMap(exchange<{models:DeviceModelEntry[]}>(source, restore ? 'POST' : 'GET'),
    data => Array.isArray(data.models) ? Effect.succeed(data.models) : Effect.fail(Error('设备型号响应无效')),
  ));
}

export const protocols = workspaceTask(Effect.flatMap(exchange<{protocols:ProtocolSchema[]}>('device-protocols'),
  data => Array.isArray(data.protocols) ? Effect.succeed(data.protocols) : Effect.fail(Error('协议定义响应无效')),
));

export function details(name: string, history = true) {
  return workspaceTask(Effect.flatMap(exchange<ModelDetails>(path(name) + '/details'), data =>
    Array.isArray(data.usage) && (!history || Array.isArray(data.history))
      ? Effect.succeed(data) : Effect.fail(Error(history ? '型号详情响应无效' : '引用查询响应无效')),
  ));
}

export function saveModel(definition: DeviceModel, revision: string | null) {
  return workspaceTask(exchange<DeviceModelEntry>(path(definition.name), 'PUT', {body:{revision, definition}}));
}

export function deleteModel(entry: DeviceModelEntry) {
  return workspaceTask(exchange<void>(path(entry.definition.name), 'DELETE', {body:{revision:entry.revision}}));
}
