import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Stream from 'effect/Stream';
import * as Layer from 'effect/Layer';
import {afterEach, expect, test, vi} from 'vitest';
import {run} from '@/core/tasks';
import {Notices, noticesLayer} from '@/core/notices';
import {resourceLayer} from '@/downloads/connection';
import {downloadLayer} from '@/downloads/library';
import {ObstacleExperiment, experimentLayer} from '@/navigation/experiment-session';
import {binaries, initialExperiment, simulateExperiment} from '@/navigation/experiment';

const source = Layer.provideMerge(downloadLayer([], {
  files:() => ({keys:async () => [], get:async () => undefined, put:async () => {}, remove:async () => {}}),
  watch:() => undefined,
}), resourceLayer);
const map = {
  width:2, height:1, resolution:.1, origin:[0,0], point_count:1,
  hits:[100,100], geometry:[100,0], model:[100,0],
  cells:[
    {x:0, y:0, keep_score:1, reference_obstacle:true, offset:0, count:0},
    {x:1, y:0, keep_score:0, reference_obstacle:false, offset:0, count:1},
  ],
};

afterEach(() => vi.unstubAllGlobals());

function server(cloud: number[], patches: number[]) {
  const fetch = vi.fn(async (url: string, _options?: RequestInit) => {
    if (url === binaries[0]) return new Response(new Float32Array(cloud));
    if (url === binaries[1]) return new Response(new Float32Array(patches));
    if (url.endsWith('/view.json')) return Response.json(map);
    throw Error('unexpected path');
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

test('opens the preferred evidence cell only after the map and both point buffers agree', async () => {
  const fetch = server([1,2,3], [1,2,3,0,1]);
  const result = await run(Effect.provide(initialExperiment, source));
  expect(result.selected).toBe(1);
  expect(Array.from(result.loaded.cloud)).toEqual([1,2,3]);
  expect(Array.from(result.loaded.patches)).toEqual([1,2,3,0,1]);
  expect(fetch).toHaveBeenCalledTimes(3);
});

test.each([{cloud:[1,2], patches:[1,2,3,0,1]}, {cloud:[1,2,3], patches:[]}])(
  'rejects a mismatched or truncated initial buffer before displaying the experiment', async ({cloud, patches}) => {
    server(cloud, patches);
    await expect(run(Effect.provide(initialExperiment, source))).rejects.toThrow('实验数据尺寸异常');
  },
);

test('invalid noise density is refused before any simulation request', async () => {
  const fetch = server([], []);
  await expect(run(Effect.provide(simulateExperiment(-1, 9811), source))).rejects.toThrow('噪点密度');
  expect(fetch).not.toHaveBeenCalled();
});

const experiment = experimentLayer.pipe(Layer.provideMerge(Layer.merge(source, noticesLayer)));

test('an incomplete initial sample exposes a retry before any map or point buffers become visible', async () => {
  server([], [1,2,3,0,1]);
  await run(Effect.gen(function*() {
    const session = yield* ObstacleExperiment;
    yield* Stream.runHead(Stream.filter(session.changes, snapshot => !!snapshot.error));
    const failed = yield* session.snapshot;
    expect(failed.loaded).toBeUndefined();
    expect(failed.error).toContain('实验数据尺寸异常');
    server([1,2,3], [1,2,3,0,1]);
    yield* session.retry;
    expect(yield* session.snapshot).toMatchObject({selected:1, running:false, loaded:{meta:map}});
    expect((yield* session.snapshot).error).toBeUndefined();
  }).pipe(Effect.provide(experiment)));
});

test('a pending simulation retains the old sample, ignores duplicate submissions and keeps the selection on failure', async () => {
  const fetch = server([1,2,3], [1,2,3,0,1]);
  const submitted = Deferred.makeUnsafe<void>();
  let finish!: (response:Response) => void;
  await run(Effect.gen(function*() {
    const session = yield* ObstacleExperiment;
    yield* Stream.runHead(Stream.filter(session.changes, snapshot => !!snapshot.loaded));
    const previous = (yield* session.snapshot).loaded;
    fetch.mockImplementationOnce(() => {
      Deferred.doneUnsafe(submitted, Effect.void);
      return new Promise<Response>(resolve => { finish = resolve; });
    });
    const started = yield* Effect.forkChild(session.simulate(12));
    yield* Deferred.await(submitted);
    yield* session.simulate(15, true);
    yield* session.select(0);
    const active = yield* session.snapshot;
    expect(active.loaded).toBe(previous);
    expect(active.running).toBe(true);
    finish(Response.json({message:'推演端不可用'}, {status:503}));
    yield* Fiber.join(started);
    const result = yield* session.snapshot;
    expect(result.loaded).toBe(previous);
    expect(result).toMatchObject({running:false, selected:0});
    expect(yield* (yield* Notices).snapshot).toMatchObject([{severity:'error', message:'推演端不可用'}]);
  }).pipe(Effect.provide(experiment)));
  const submissions = fetch.mock.calls.filter(([,options]) => options?.method === 'POST');
  expect(submissions).toHaveLength(1);
  expect(JSON.parse(String(submissions[0][1]?.body))).toEqual({density:12, seed:9811});
});
