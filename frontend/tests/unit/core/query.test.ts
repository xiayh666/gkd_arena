import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {openQuery} from '@/core/query';

class Catalog extends Context.Service<Catalog, {read: Effect.Effect<number>}>()('test/Catalog') {}

test('a query can change its source, retain confirmed data on failure and pause without React', async () => {
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const query = yield* openQuery<number>();
    yield* query.reload(() => Effect.flatMap(Catalog, port => port.read));
    expect(yield* query.snapshot).toEqual({status:'success', data:0});
    yield* query.reload(() => Effect.fail(Error('offline')));
    expect(yield* query.snapshot).toMatchObject({status:'failure', data:0, error:{message:'offline'}});
    const aborted = vi.fn();
    yield* query.reload(() => Effect.ensuring(Effect.never, Effect.sync(aborted)));
    yield* query.update(n => n + 1);
    expect(aborted).toHaveBeenCalledOnce();
    expect(yield* query.snapshot).toEqual({status:'success', data:1});
    yield* query.pause;
    yield* query.update(n => n + 1);
    expect(yield* query.snapshot).toEqual({status:'success', data:1});
    yield* query.reload(() => Effect.succeed(3));
    expect(yield* query.snapshot).toEqual({status:'success', data:3});
  })).pipe(Effect.provideService(Catalog, {read:Effect.succeed(0)})));
});

test('a loader which requests a second read cannot interrupt its own replacement', async () => {
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const query = yield* openQuery<string>();
    const gate = yield* Deferred.make<string>();
    yield* query.reload(() => Effect.andThen(query.reload(() => Deferred.await(gate)), Effect.succeed('first')));
    yield* Deferred.succeed(gate, 'second');
    yield* Effect.yieldNow;
    expect(yield* query.snapshot).toEqual({status:'success', data:'second'});
  })));
});
