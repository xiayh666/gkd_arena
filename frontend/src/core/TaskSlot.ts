import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import {asError} from './tasks';

export type Completion<A> = {
  success?: (value: A) => void;
  failure: (error: Error) => void;
  settled?: () => void;
};

/** One foreground operation. Reads may replace older reads. Writes are
 * exclusive by default, so another click cannot resubmit a pending command. */
export class TaskSlot {
  private active?: AbortController;

  get busy() { return this.active !== undefined; }

  cancel = () => {
    const previous = this.active;
    this.active = undefined;
    previous?.abort();
  };

  async start<A, E>(task: Effect.Effect<A, E>, events: Completion<A>, policy: 'exclusive' | 'latest' = 'exclusive') {
    if (this.active && policy === 'exclusive') return;
    const previous = this.active;
    // Reserve before evaluating even a synchronous first step (it may
    // synchronously dispatch another command or unmount the owner).
    const owner = this.active = new AbortController();
    previous?.abort();
    if (this.active !== owner) return;
    const exit = await Effect.runPromiseExit(task, {signal: owner.signal});
    if (this.active !== owner) return;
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
