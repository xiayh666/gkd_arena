import * as Effect from 'effect/Effect';
import {attempt, fromPromise, withDeadline} from '../core/tasks';
import {binaryTask} from '../downloads/library';
import {resourceResponse} from '../downloads/resources';
import {decodeSimulation, type ExperimentData} from './obstacle-simulation';

const base = '/experiments/obstacles-v2/';
export const binaries = ['cloud.bin', 'patches.bin'].map(name => base + name);

async function part(path: string, signal: AbortSignal) {
  const response = await resourceResponse(path, {signal});
  if (!response.ok) throw Error('实验数据加载失败');
  return response;
}

const array = (url: string) => binaryTask(url, bytes => bytes,
  async signal => (await part(url, signal)).arrayBuffer());

export const initialExperiment = Effect.all({
  meta: fromPromise<ExperimentData>(async signal => (await part(base + 'view.json', signal)).json()),
  cloud: array(binaries[0]),
  patches: array(binaries[1]),
}, {concurrency:'unbounded'}).pipe(Effect.flatMap(({meta, cloud, patches}) =>
  attempt(() => {
    const preferred = meta.cells.find(c => !c.reference_obstacle && meta.model[c.y * meta.width + c.x] === 0)
      ?? meta.cells[0];
    return {
      loaded: {meta, cloud:new Float32Array(cloud), patches:new Float32Array(patches)},
      selected: preferred ? preferred.y * meta.width + preferred.x : -1,
    };
  }),
));

export function simulateExperiment(density: number, seed: number) {
  const run = fromPromise(async signal => {
    const response = await resourceResponse('/api/v1/experiments/obstacles/simulate', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({density,seed}), signal,
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw Error(error?.message || '推演请求失败');
    }
    return decodeSimulation(await response.arrayBuffer());
  });
  // Allow the server's 90 s cold start plus time to receive the point cloud.
  return withDeadline(run, 110_000);
}
