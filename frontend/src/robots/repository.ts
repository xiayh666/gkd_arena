import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import type {ProgramDocument, ProgramSpec, RobotVariant, RobotVariantSpec, VisualModel} from '../api';
import {deviceModel, motorDrive, visualModel} from '../application/contracts';
import {contract, list} from '../core/contract';
import {exchange} from '../core/http';
import {fromPromise} from '../core/tasks';
import {requestResource} from '../downloads/resources';

const id = S.NonEmptyString;
const names = list(S.String);
const programFields = {
  native_launch: S.optional(S.Struct({
    executable: S.String, configuration: S.NullOr(S.String), arguments: names,
  })),
  files: S.optional(S.NullOr(list(S.Struct({source:S.String, target:S.String})))),
  id, purpose: S.Literals(['control', 'vision', 'navigation', 'other']),
  execution: S.Union([
    S.Struct({kind: S.Literal('native')}),
    S.Struct({kind: S.Literal('docker_image'), image: S.String}),
  ]),
  command: S.NullOr(names), interfaces: names, depends_on: names, critical: S.Boolean,
  ready_file: S.NullOr(S.String),
};
const programSchema = (number: typeof S.Finite | typeof S.Int) => S.Struct({
  ...programFields, startup_timeout_ms:number,
  restart: S.Union([
    S.Struct({mode: S.Literal('never')}),
    S.Struct({mode: S.Literal('on_failure'), max_retries:number, backoff_ms:number}),
  ]),
}) satisfies S.Schema<ProgramSpec>;
const program = programSchema(S.Int);
const programDocument = S.Struct({revision: id, programs: list(program)});
const programsResponse = contract<ProgramDocument>(programDocument, '程序配置响应无效');
// Intermediate numeric input may still need correction. Keep it in the
// draft until programValidation permits a complete integer-valued write.
export const isProgramDraft = S.is(S.Struct({revision:id, programs:list(programSchema(S.Finite))}));

const labels = S.Record(S.String, S.String);
const interfaces = S.Struct({
  can: list(S.Struct({name:S.String, bitrate:S.Finite})),
  serial: list(S.Struct({
    name:S.String, baud_rate:S.Finite, data_bits:S.Finite, stop_bits:S.Finite,
    parity:S.Literals(['none','even','odd']),
  })),
  network: list(S.Struct({
    name:S.String, protocol:S.Literals(['tcp','udp']), address:S.Literals(['127.0.0.1','::1']), port:S.Finite,
  })),
  components:S.Record(S.String, S.Struct({interface:S.String, address:S.optional(S.Finite)})),
  programs:S.Record(S.String, names),
});
const mount = S.Struct({
  parent:S.String, translation_m:S.mutable(S.Tuple([S.Finite,S.Finite,S.Finite])),
  rotation:S.mutable(S.Tuple([S.Finite,S.Finite,S.Finite,S.Finite])),
});
const component = S.Struct({
  name:S.String, kind:S.Literals(['component','appearance']),
  component_type:S.optional(S.Literals(['custom','camera','lidar','video','motor'])),
  description:S.optional(S.String), model:S.optional(S.String),
  motor:S.optional(S.NullOr(S.Struct({
    name:S.String, model:S.String, bus:S.String, id:S.Finite, joint:S.String,
    ratio:S.Finite, direction:S.Finite, encoder_offset_rad:S.Finite,
    protocol_config:S.optional(S.NullOr(S.Record(S.String, S.Unknown))), drive:S.optional(motorDrive),
  }))),
  camera:S.optional(S.Struct({
    enabled:S.optional(S.Boolean), mount:S.optional(mount), width:S.Finite, height:S.Finite, fps:S.Finite, fov_deg:S.Finite,
  })),
  video:S.optional(S.Struct({codec:S.Literals(['h264','h265']), bitrate_mbps:S.Finite})),
  lidar:S.optional(S.Struct({
    enabled:S.Boolean, housing:S.optional(S.Boolean), bracket:S.optional(S.Boolean), mount,
    horizontal_resolution:S.Finite, vertical_resolution:S.Finite, max_range_m:S.Finite,
  })),
});
const variantSpec = S.Struct({
  name: S.String, colors: labels, motors: labels, parts: S.optional(S.Record(S.String, names)),
  motor_drives:S.optional(S.Record(S.String, motorDrive)),
  programs: S.optional(list(program)), device_models: S.optional(list(deviceModel)),
  interfaces: S.optional(interfaces), component_names:S.optional(labels), removed_components:S.optional(names),
  mesh_colors:S.optional(labels), entries:S.optional(S.Record(S.String, component)),
}) satisfies S.Schema<RobotVariantSpec>;
export const isVariantDraft = S.is(S.Struct({revision: id, spec: variantSpec}));
const variant = S.Struct({id, revision: id, spec: variantSpec, prototype: S.String, visual: S.NullOr(visualModel)});
const variantsResponse = contract<RobotVariant[]>(list(variant), '装配目录响应无效');
const variantResponse = contract<RobotVariant>(variant, '装配保存响应无效');
const usage = S.Struct({revision: id, loaded: S.Boolean,
  scenes: list(S.Struct({project: id, scene: id, instance: id})),
});
export type Usage = typeof usage.Type;

const definitionPath = (key: string) => 'definitions/' + encodeURIComponent(key);
export function programRepository(key: string, variantId?: string) {
  const variant = variantId && variantId !== 'default' ? '/variants/' + encodeURIComponent(variantId) : '';
  const path = definitionPath(key) + variant + '/programs';
  return {
    draftKey: 'arena.program.draft.v1.' + path,
    read: Effect.flatMap(exchange(path), programsResponse),
    save: (revision: string, programs: ProgramSpec[]) =>
      Effect.flatMap(exchange(path, 'PUT', {body: {revision, programs}}), programsResponse),
  };
}

export function variantRepository(key: string) {
  const root = definitionPath(key) + '/variants';
  const path = (id: string) => root + '/' + encodeURIComponent(id);
  const readOnly = () => Effect.fail(Error('默认配置只读。'));
  return {
    draftKey: (id: string) => root + '/' + id,
    selectionKey: root + '.selected',
    read: Effect.flatMap(exchange(root), variantsResponse),
    save: (id: string, revision: string | null, spec: RobotVariantSpec) =>
      id === 'default' ? readOnly() : exchange(path(id), 'PUT', {body: {revision, spec}}).pipe(
        Effect.flatMap(variantResponse),
        Effect.filterOrFail(saved => saved.id === id, () => Error('装配保存标识不一致，请重新加载。')),
      ),
    remove: ({id, revision}: RobotVariant) => id === 'default' ? readOnly() : exchange(path(id), 'DELETE', {body: {revision}}),
  };
}

const robotPath = (key: string) => 'robots/' + encodeURIComponent(key);
export const robotUsage = (key: string) => Effect.flatMap(exchange(robotPath(key) + '/usage'),
  contract(usage, '机器人引用响应无效'));
export const removeRobot = (key: string, {revision, loaded, scenes}: Usage) =>
  loaded || scenes.length ? Effect.fail(Error('请先移除机器人引用。'))
    : exchange(robotPath(key), 'DELETE', {body: {revision}});

export function createRobot(name: string, version: string, source?: {model: string} | {source: string}) {
  return exchange('robots', 'POST', {body: {name, version, ...source}});
}

const choice = S.Struct({id, drives: S.Int, visual:visualModel});
export type Choice = {id: string; drives: number; filename?: string; visual: VisualModel};
export const modelChoices = Effect.flatMap(exchange('robot-models'),
  contract<Choice[]>(list(choice), '请更新 Arena 服务'));

export const uploadModel = Effect.fn('Robots.uploadModel')(function*(file: File, scale: string) {
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (!ext || !['stl', 'step', 'stp'].includes(ext)) return yield* Effect.fail(Error('请选择 STL、STEP 或 STP 文件'));
  if (!file.size || file.size > 320 * 1024 * 1024) return yield* Effect.fail(Error('请选择非空且不超过 320 MB 的文件'));
  const path = ext === 'stl' ? 'stl/' + encodeURIComponent(scale) : 'step/mm';
  const response = yield* requestResource('/api/v1/robot-models/upload/' + path, {
    method: 'POST', body: file, headers: {'Content-Type': 'application/octet-stream'},
  });
  if (response.status === 413) return yield* Effect.fail(Error('模型超过上传限制'));
  const data = yield* fromPromise<unknown>(() => response.json());
  if (!response.ok) {
    const message = S.is(S.Struct({message: S.String}))(data) ? data.message : '上传失败';
    return yield* Effect.fail(Error(message));
  }
  const model = yield* contract<Choice>(choice, '模型上传响应无效')(data);
  return {...model, filename: file.name};
});
