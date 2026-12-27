import * as S from 'effect/Schema';
import * as Effect from 'effect/Effect';
import {WorkspaceTransport} from '../core/http';
import {scaleRange} from '../scene/transform';
import {feedback, observations} from '../core/sampling';
import type {SimResponse} from '../simulation/runtime';
import type {NavigationGrid, NavigationResult} from './navigation-view';

// Raster and point buffers are read at 10 Hz. Check their shape without
// building a second representation or decoding each point into a new object.
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const vector = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(finite);
const grid = S.declare<NavigationGrid>((value): value is NavigationGrid => {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Partial<NavigationGrid>;
  return finite(raw.resolution) && raw.resolution > 0 && vector(raw.origin, 2) &&
    finite(raw.width) && Number.isInteger(raw.width) && raw.width > 0 &&
    finite(raw.height) && Number.isInteger(raw.height) && raw.height > 0 &&
    Array.isArray(raw.data) && raw.data.length === raw.width * raw.height && raw.data.every(finite);
});
const points = S.declare<number[][]>((v): v is number[][] =>
  Array.isArray(v) && v.every(point => vector(point, 3)));
const raster = S.optional(S.NullOr(grid));
const comparison = S.Struct({
  sequence:S.Finite, time_ns:S.Finite, model_sha256:S.String, threshold:S.Finite,
  raw_hit_cells:S.Finite, removed_cells:S.Finite, kept_hit_cells:S.Finite, evidence_points:S.Finite,
  raw_grid:grid, grid, timings_ms:S.Struct({features:S.Finite, network:S.Finite, total:S.Finite}),
});
const envelope = S.is(S.Struct({
  available:S.Boolean, runtime_generation:S.NullOr(S.String), reason:S.String,
  robot_scale:S.optional(S.Finite.check(S.isBetween(scaleRange))),
  snapshot:S.NullOr(S.Struct({
    state:S.String, sequence:S.NullOr(S.Finite), generation:S.optional(S.NullOr(S.Array(S.Finite))),
    pointcloud:points, trajectory:points, grid:raster, support_grid:raster, current_obstacle_grid:raster,
    denoise:S.optional(S.NullOr(S.Struct({state:S.String, result:S.NullOr(comparison)}))),
    planning:S.optional(S.NullOr(S.Struct({
      state:S.String, route:S.Array(S.Tuple([S.Finite, S.Finite])), inflation_cost_grid:raster,
      remaining_distance:S.optional(S.NullOr(S.Finite)), compute_ms:S.optional(S.NullOr(S.Finite)),
      config_revision:S.optional(S.NullOr(S.Int)), mission_id:S.optional(S.NullOr(S.String)),
    }))),
  })),
}));
const read = feedback(S.declare<NavigationResult>((data): data is NavigationResult =>
  envelope(data) && (!data.available || data.snapshot !== null)), '导航数据不可用');

export function navigationFeedback(response: SimResponse, robot: string) {
  const path = '/api/v1/robots/' + encodeURIComponent(robot) + '/navigation';
  return read(signal => response(path, {cache:'no-store', signal}));
}

export const observeNavigation = Effect.fn('Navigation.observe')(function*(
  robot: string, simulation: SimResponse | undefined, visible: () => boolean,
  publish: (value: NavigationResult | null) => void,
) {
  const transport = yield* WorkspaceTransport;
  const response = simulation ?? transport.send;
  return yield* observations({
    interval: 100, timeout: 1500, enabled: visible,
    read: navigationFeedback(response, robot), accept: publish, unavailable: () => publish(null),
  });
});
