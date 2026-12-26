import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';

// Waking a Deferred can resume another fiber synchronously. Hand off the
// resolver itself, so receiving a request also means we can reply to it.
export function pendingResponse() {
  const received = Deferred.makeUnsafe<(response: Response) => void>();
  const send = () => new Promise<Response>(resolve => {
    Deferred.doneUnsafe(received, Effect.succeed(resolve));
  });
  return {send, received: Deferred.await(received)};
}
