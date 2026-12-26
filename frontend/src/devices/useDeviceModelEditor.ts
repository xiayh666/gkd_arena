import * as S from 'effect/Schema';
import {useStorageKey} from '../accounts/account';
import type {DeviceModel} from '../api';
import {deviceModel} from '../application/contracts';
import {workspaceTask} from '../application/workspace';
import {useNotifications} from '../ui/notifications';
import {useRevision} from '../ui/useRevision';
import {saveModel} from './catalog';
import {modelErrors, sameModel, type DeviceModelEntry, type ProtocolSchema} from './device-models';

interface Form {draft: DeviceModel; parameters: string}
const form = ({definition}: DeviceModelEntry): Form =>
  ({draft:definition, parameters:JSON.stringify(definition.parameters, null, 2)});

// A cleared numeric input serializes as null and an incomplete JSON edit
// has no parsed equivalent yet. Keep both in drafts, never in a PUT.
const cached = S.is(S.Struct({
  revision: S.NonEmptyString, parameters: S.String,
  draft: S.Struct({...deviceModel.fields, command_limit:S.NullOr(S.Finite), reduction:S.NullOr(S.Finite)}),
}));
const object = S.is(S.Record(S.String, S.Unknown));
function parse(raw: string) {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (object(parsed)) return parsed;
  } catch { /* Retain the editor text until complete. */ }
}
function same(left: Form, right: Form) {
  return sameModel(left.draft, right.draft) && (left.parameters === right.parameters ||
    sameModel(parse(left.parameters), right.draft.parameters));
}

export function useDeviceModelEditor(entry: DeviceModelEntry, schemas: ProtocolSchema[], onSaved: (saved: DeviceModelEntry) => void) {
  const notify = useNotifications();
  const name = entry.definition.name;
  const key = useStorageKey('arena.device-model.' + name);
  const errorsFor = ({draft, parameters}: Form) =>
    modelErrors(draft, schemas.find(s => s.id === draft.protocol), parameters);
  const edit = useRevision<DeviceModelEntry, Form>(key, entry, {
    value: form, same,
    decode(raw) {
      if (!cached(raw) || raw.draft.name !== name) return;
      const draft = {...raw.draft, command_limit:raw.draft.command_limit ?? NaN, reduction:raw.draft.reduction ?? NaN};
      return {revision:raw.revision, value:{draft, parameters:raw.parameters}};
    },
    encode: value => value,
    valid: value => !Object.keys(errorsFor(value)).length,
    readOnly: entry.read_only,
    explicitRetry: true,
    save: (revision, value) => workspaceTask(saveModel(value.draft, revision)),
    committed: onSaved,
    rejected: error => notify('型号自动保存失败，草稿已保留：' + error, 'error'),
  });
  const value = edit.draft ?? form(entry);
  const patch = (fields: Partial<DeviceModel>) => edit.modify(previous => ({
    draft:{...previous.draft, ...fields},
    parameters: fields.parameters ? JSON.stringify(fields.parameters, null, 2) : previous.parameters,
  }));
  const raw = (parameters: string) => edit.modify(({draft}) => {
    const parsed = parse(parameters);
    return {parameters, draft:parsed ? {...draft, parameters:parsed} : draft};
  });
  return {
    ...value, patch, raw, errors:errorsFor(value), saving:edit.saving, dirty:edit.dirty,
    blocked:!!edit.blocked, failure:edit.failure?.message ?? '', discard:edit.discard, retry:edit.retry,
  };
}
