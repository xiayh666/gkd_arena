import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';

export type Severity = 'info' | 'success' | 'warning' | 'error';
export type Notice = {readonly id: number; readonly message: string; readonly severity: Severity};

const make = Effect.gen(function*() {
  const queue = yield* SubscriptionRef.make<readonly Notice[]>([]);
  let next = 0;
  const post = (message: string, severity: Severity = 'info') => SubscriptionRef.update(queue,
    items => items.some(item => item.message === message) ? items : [...items, {id: ++next, message, severity}].slice(-8));
  // A late timeout or close event from an old snackbar must not skip a newer one.
  const dismiss = (id: number) => SubscriptionRef.update(queue, items => items[0]?.id === id ? items.slice(1) : items);
  return {post, dismiss, changes: SubscriptionRef.changes(queue), snapshot: SubscriptionRef.get(queue)};
});

export class Notices extends Context.Service<Notices, Effect.Success<typeof make>>()('arena/Notices') {}
export const noticesLayer = Layer.effect(Notices, make);
