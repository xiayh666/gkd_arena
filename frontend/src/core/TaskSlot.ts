import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import {asError} from './tasks';

export type Completion<A> = {
  success?: (value: A) => void;
  failure: (error: Error) => void;
  settled?: () => void;
};

/** One foreground operation. Reads may replace older reads. Writes are
 * exclusive by default, so another click cannot resubmit a pending command. */
export class TaskSlot {
  private active?: Fiber.Fiber<unknown, unknown>;

  get busy() { return this.active !== undefined; }

  cancel = () => {
    const previous = this.active;
    this.active = undefined;
    if (previous) Effect.runFork(Fiber.interrupt(previous));
  };

  async start<A, E>(task: Effect.Effect<A, E>, events: Completion<A>, policy: 'exclusive' | 'latest' = 'exclusive') {
    if (this.active && policy === 'exclusive') return;
    this.cancel();
    const fiber = Effect.runFork(task);
    this.active = fiber;
    const exit = await Effect.runPromise(Fiber.await(fiber));
    if (this.active !== fiber) return;
    this.active = undefined;
    try {
      if (exit._tag === 'Success') {
        events.success?.(exit.value);
        return exit.value;
      }
      if (!Cause.hasInterruptsOnly(exit.cause)) events.failure(asError(Cause.squash(exit.cause)));
    } finally {
      events.settled?.();
    }
  }
}
