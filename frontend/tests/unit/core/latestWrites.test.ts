import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {latestWrites} from '@/core/latestWrites';
import {run} from '@/core/tasks';

test('keeps one waiting value and never sends a queued setting after a rejection', async () => {
  const sent: number[] = [], rejected = vi.fn();
  await run(Effect.scoped(Effect.gen(function*() {
    const started = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const third = yield* Deferred.make<void>();
    const failed = yield* Deferred.make<void>();
    const dropped = yield* Deferred.make<void>();
    const finished = yield* Deferred.make<void>();
    const write = yield* latestWrites((value: number) => Effect.gen(function*() {
      sent.push(value);
      if (value === 1) {
        yield* Deferred.succeed(started, undefined);
        yield* Deferred.await(resume);
      }
      if (value === 3) {
        yield* Deferred.succeed(third, undefined);
        yield* Deferred.await(failed);
        return yield* Effect.fail(Error('conflict'));
      }
      if (value === 5) yield* Deferred.succeed(finished, undefined);
    }), (error, input) => { rejected(error, input); Deferred.doneUnsafe(dropped, Effect.void); });
    write(1);
    yield* Deferred.await(started);
    write(2);
    write(3);
    yield* Deferred.succeed(resume, undefined);
    yield* Deferred.await(third);
    expect(sent).toEqual([1, 3]);
    write(4);
    yield* Deferred.succeed(failed, undefined);
    yield* Deferred.await(dropped);
    expect(rejected).toHaveBeenCalledOnce();
    write(5);
    yield* Deferred.await(finished);
  })));
  expect(sent).toEqual([1, 3, 5]);
});
