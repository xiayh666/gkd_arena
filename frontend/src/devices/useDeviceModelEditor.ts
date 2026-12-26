import {useStorageKey} from '../accounts/account';
import type {DeviceModel} from '../api';
import {useServices} from '../ui/Application';
import {useRevision} from '../ui/useRevision';
import type {DeviceModelEntry, ProtocolSchema} from './device-models';
import {editParameters, formErrors, modelRules, modelSaveFailed, patchModel} from './editing';

export function useDeviceModelEditor(entry: DeviceModelEntry, schemas: ProtocolSchema[], onSaved: (saved: DeviceModelEntry) => void) {
  const app = useServices();
  const key = useStorageKey('arena.device-model.' + entry.definition.name);
  const rules = modelRules(entry, schemas);
  const edit = useRevision(key, entry, {
    ...rules,
    committed:onSaved,
    rejected:error => app.dispatch(modelSaveFailed(error)),
  });
  const value = edit.draft ?? rules.value(entry);
  return {
    ...value,
    patch:(fields: Partial<DeviceModel>) => edit.modify(previous => patchModel(previous, fields)),
    raw:(parameters: string) => edit.modify(previous => editParameters(previous.draft, parameters)),
    errors:formErrors(value, schemas), saving:edit.saving, dirty:edit.dirty,
    blocked:!!edit.blocked, failure:edit.failure?.message ?? '', discard:edit.discard, retry:edit.retry,
  };
}
