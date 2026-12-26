import * as Effect from 'effect/Effect';
import type {Catalog, Operation, Workspace} from '../api';
import {exchange} from './http';

export const directory = Effect.all({
  catalog: exchange<Catalog>('catalog'),
  project: exchange<Workspace>('project'),
  listing: exchange<{projects: {id: string}[]}>('directory').pipe(
    Effect.catch(() => Effect.succeed(null)),
  ),
}, {concurrency: 'unbounded'}).pipe(
  Effect.map(({catalog, project, listing}) => ({
    catalog, project, projects: listing?.projects ?? [{id: project.id}],
  })),
);

// Submit exactly once. The only repeated operation is reading the returned job.
export function waitForOperation<R>(initial: Operation, read: (id: string) => Effect.Effect<Operation, Error, R>,
                                    delay: number, progress?: () => void) {
  return Effect.gen(function*() {
    let op = initial;
    const id = initial.id;
    while (op.state === 'queued' || op.state === 'running') {
      if (!id) return yield* Effect.fail(Error('缺少操作标识，请刷新状态。'));
      progress?.();
      yield* Effect.sleep(delay);
      op = yield* read(id);
      if (op.id !== id) return yield* Effect.fail(Error('操作标识已变更，请刷新状态。'));
    }
    if (op.state !== 'completed') return yield* Effect.fail(Error(op.message || '操作失败'));
  });
}

export function operation(path: string, progress: () => void, delay = 500) {
  return Effect.flatMap(exchange<Operation>(path, 'POST'), op => waitForOperation(
    op, id => exchange<Operation>('operations/' + encodeURIComponent(id)), delay, progress,
  ));
}
