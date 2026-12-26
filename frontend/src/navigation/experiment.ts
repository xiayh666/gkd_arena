import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {contract} from '../core/contract';
import {afterTask, resolve, task} from '../core/preparation';
import {attempt, fromPromise, withDeadline} from '../core/tasks';
import {readBinary} from '../downloads/library';
import {requestResource} from '../downloads/resources';
import {decodeSimulation, validNoiseDensity, type ExperimentData} from './obstacle-simulation';

const base = '/experiments/obstacles-v2/';
export const binaries = ['cloud.bin', 'patches.bin'].map(name => base + name);

// The map and both point buffers form one display unit. Check the dimensions
// before mounting a renderer, without copying a potentially large raster.
const validGeneration = S.is(S.Struct({
  density:S.Finite, seed:S.Int, noise_count:S.Int, elapsed_ms:S.Finite,
  timings_ms:S.optional(S.Struct({network:S.Finite, features:S.Finite})),
}));
const validReport = S.is(S.Struct({injected_noise_points:S.Int}));
const metadata = contract(S.declare<ExperimentData>((input): input is ExperimentData => {
  if (!input || typeof input !== 'object') return false;
  const value = input as ExperimentData;
  const {width, height, resolution, origin, cells, point_count} = value;
  return Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0 &&
    width * height <= 1_000_000 && Number.isFinite(resolution) && resolution > 0 &&
    Number.isInteger(point_count) && point_count >= 0 &&
    (value.generation === undefined || validGeneration(value.generation)) &&
    (value.report === undefined || validReport(value.report)) &&
    Array.isArray(origin) && origin.length >= 2 && origin.every(Number.isFinite) &&
    [value.hits, value.geometry, value.model].every(grid => Array.isArray(grid) && grid.length === width * height) &&
    Array.isArray(cells) && cells.every(cell => cell &&
      Number.isInteger(cell.x) && cell.x >= 0 && cell.x < width &&
      Number.isInteger(cell.y) && cell.y >= 0 && cell.y < height &&
      Number.isInteger(cell.offset) && cell.offset >= 0 && Number.isInteger(cell.count) && cell.count >= 0 &&
      Number.isFinite(cell.keep_score));
}), '实验地图格式异常');

const array = (url: string) => readBinary(url, bytes => bytes, async signal => {
  // Only an unmanaged file on the standalone server takes this path.
  const response = await fetch(url, {signal});
  if (!response.ok) throw Error('实验数据加载失败');
  return response.arrayBuffer();
});

export const initialExperiment = Effect.fn('Navigation.loadExperiment')(function*() {
  const map = task(Effect.gen(function*() {
    const response = yield* requestResource(base + 'view.json');
    if (!response.ok) return yield* Effect.fail(Error('实验数据加载失败'));
    return yield* metadata(yield* fromPromise<unknown>(() => response.json()));
  }));
  const evidence = afterTask([map, task(array(binaries[0])), task(array(binaries[1]))],
    (meta, cloud, patches) => attempt(() => {
      if (cloud.byteLength !== meta.point_count * 12 || patches.byteLength % 20 ||
          meta.cells.some(cell => (cell.offset + cell.count) * 20 > patches.byteLength))
        throw Error('实验数据尺寸异常');
      const preferred = meta.cells.find(c => !c.reference_obstacle && meta.model[c.y * meta.width + c.x] === 0)
        ?? meta.cells[0];
      return {
        loaded: {meta, cloud:new Float32Array(cloud), patches:new Float32Array(patches)},
        selected: preferred ? preferred.y * meta.width + preferred.x : -1,
      };
    }));
  return yield* Effect.scoped(resolve(evidence));
})();

export const simulateExperiment = Effect.fn('Navigation.simulateExperiment')(function*(density: number, seed: number) {
  if (!validNoiseDensity(density)) return yield* Effect.fail(Error('噪点密度须在 0 至 200 点/平方米之间'));
  const run = Effect.gen(function*() {
    const response = yield* requestResource('/api/v1/experiments/obstacles/simulate', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({density,seed}),
    });
    if (!response.ok) {
      const detail = yield* fromPromise(() => response.json().catch(() => null));
      return yield* Effect.fail(Error(detail?.message || '推演请求失败'));
    }
    const loaded = yield* fromPromise(async () => decodeSimulation(await response.arrayBuffer()));
    yield* metadata(loaded.meta);
    return loaded;
  });
  // Allow the server's 90 s cold start plus time to receive the point cloud.
  return yield* withDeadline(run, 110_000);
});
