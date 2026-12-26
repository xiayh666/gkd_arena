import * as Effect from 'effect/Effect';
import * as Scope from 'effect/Scope';
import * as Exit from 'effect/Exit';
import {expect, test, vi} from 'vitest';
import {changes} from '@/core/changes';

test('each subscription receives only changes within its lifetime and from its own application', async () => {
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const channel = yield* changes<string>();
    const other = yield* changes<string>();
    const events: string[] = [];
    const listen = (id: number) => channel.listen(message => Effect.sync(() => { events.push(id + message); }));
    yield* channel.publish('past');
    const page = yield* Scope.make();
    yield* Scope.provide(listen(1), page);
    yield* listen(2);
    yield* channel.publish('a');
    yield* other.publish('elsewhere');
    yield* Effect.promise(() => vi.waitFor(() => expect(events.slice().sort()).toEqual(['1a','2a'])));
    yield* Scope.close(page, Exit.void);
    yield* channel.publish('b');
    yield* channel.publish('c');
    yield* Effect.promise(() => vi.waitFor(() => expect(events.slice(2)).toEqual(['2b','2c'])));
  })));
});
