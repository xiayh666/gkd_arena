import * as S from 'effect/Schema';
import type {SceneDocument, SceneDraft} from '../api';
import {contract, list} from '../core/contract';

const coordinate = S.mutable(S.Tuple([S.Finite, S.Finite, S.Finite]));
const id = S.NonEmptyString;
export const sceneDraft = S.Struct({
  id,
  robots: list(S.Struct({
    id, template: id, model_revision: S.optional(S.NullOr(S.String)),
    translation_m: coordinate, yaw_rad: S.Finite, programs: S.NullOr(list(S.String)),
  })),
  world: S.optional(S.NullOr(S.Struct({key: S.String, fingerprint: S.String, mesh_url: S.NullOr(S.String)}))),
  ground_rolling_resistance: S.optional(S.NullOr(S.Finite)),
  ground_friction: S.optional(S.NullOr(S.Finite)),
  objects: S.optional(list(S.Struct({
    id, translation_m: coordinate, yaw_rad: S.Finite, color: S.String, mass_kg: S.NullOr(S.Finite),
    geometry: S.Union([
      S.Struct({kind: S.Literal('box'), size_m: coordinate}),
      S.Struct({kind: S.Literal('sphere'), radius_m: S.Finite}),
      S.Struct({kind: S.Literal('cylinder'), radius_m: S.Finite, height_m: S.Finite}),
    ]),
  }))),
}) satisfies S.Schema<SceneDraft>;

export const sceneDocument = S.Struct({key: id, revision: S.String, document: sceneDraft});
export const sceneResponse = contract<SceneDocument>(sceneDocument, '场景响应无效');
export const importDocument = contract(S.Struct({
  format: S.Literal('arena.scene.v1'), document: sceneDraft,
}), '请选择从 Arena 导出的场景文件。');
export const isDraftCache = S.is(S.Struct({saved: sceneDocument, draft: sceneDraft}));
