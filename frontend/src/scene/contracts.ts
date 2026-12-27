import * as S from 'effect/Schema';
import type {SceneDocument, SceneDraft} from '../api';
import {validScale} from './transform';
import {contract, list} from '../core/contract';

const coordinate = S.mutable(S.Tuple([S.Finite, S.Finite, S.Finite]));
const transform = {
  translation_m:coordinate, yaw_rad:S.Finite, roll_rad:S.optional(S.Finite), pitch_rad:S.optional(S.Finite),
  scale:S.optional(coordinate),
};
const scaleFilter = S.makeFilter<Parameters<typeof validScale>[0]>(validScale);
const id = S.NonEmptyString;
const sceneSchema = (instanceId: typeof S.String | typeof S.NonEmptyString) => S.Struct({
  id,
  robots: list(S.Struct({
    id: instanceId, template: id, model_revision: S.optional(S.NullOr(S.String)),
    ...transform, programs: S.NullOr(list(S.String)),
  }).check(scaleFilter)),
  world: S.optional(S.NullOr(S.Struct({key: S.String, fingerprint: S.String, mesh_url: S.NullOr(S.String)}))),
  ground_rolling_resistance: S.optional(S.NullOr(S.Finite)),
  ground_friction: S.optional(S.NullOr(S.Finite)),
  objects: S.optional(list(S.Struct({
    id: instanceId, ...transform, color: S.String, mass_kg: S.NullOr(S.Finite),
    geometry: S.Union([
      S.Struct({kind: S.Literal('box'), size_m: coordinate}),
      S.Struct({kind: S.Literal('sphere'), radius_m: S.Finite}),
      S.Struct({kind: S.Literal('cylinder'), radius_m: S.Finite, height_m: S.Finite}),
    ]),
  }).check(scaleFilter))),
}) satisfies S.Schema<SceneDraft>;

export const sceneDraft = sceneSchema(id);
export const sceneDocument = S.Struct({key: id, revision: S.String, document: sceneDraft});
export const sceneResponse = contract<SceneDocument>(sceneDocument, '场景响应无效');
export const importDocument = contract(S.Struct({
  format: S.Literal('arena.scene.v1'), document: sceneDraft,
}), '请选择从 Arena 导出的场景文件。');
// Inspector edits are cached on each keystroke, including the moment
// between clearing an instance name and entering its replacement.
export const isDraftCache = S.is(S.Struct({saved: sceneDocument, draft: sceneSchema(S.String)}));
