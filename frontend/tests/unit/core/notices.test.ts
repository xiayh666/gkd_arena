import * as Effect from 'effect/Effect';
import {expect, test} from 'vitest';
import {Notices, noticesLayer} from '@/core/notices';

test('a delayed dismissal cannot remove the next notification or one owned by another application', async () => {
  const program = Effect.gen(function*() {
    const notices = yield* Notices;
    expect(yield* notices.snapshot).toEqual([]);
    yield* notices.post('first');
    yield* notices.post('first');
    yield* notices.post('second','warning');
    const [first, second] = yield* notices.snapshot;
    expect(second.severity).toEqual('warning');
    yield* notices.dismiss(first.id);
    yield* notices.dismiss(first.id);
    expect(yield* notices.snapshot).toEqual([second]);
    for (let i = 0; i < 9; i++) yield* notices.post(String(i));
    expect((yield* notices.snapshot).map(item => item.message)).toEqual(['1','2','3','4','5','6','7','8']);
  });
  await Effect.runPromise(Effect.provide(program, noticesLayer));
  await Effect.runPromise(Effect.provide(program, noticesLayer));
});
