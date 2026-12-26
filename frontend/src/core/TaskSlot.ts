import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import type {Execute} from './application';
import {asError} from './tasks';

export type Completion<A> = {
  success?: (value: A) => void;
  failure: (error: Error) => void;
  settled?: () => void;
};

/** One foreground operation. Reads may replace older reads. Writes are
 * exclusive by default, so another click cannot resubmit a pending command. */
export class CommandSlot<R> {
  private open = false;
  constructor(private readonly execute: Execute<R>) {}

  attach() {
    this.open = true;
    return () => {
      this.open = false;
      this.cancel();
    };
  }

  get available() { return this.open && !this.busy; }
  private active?: AbortController;

  get busy() { return this.active !== undefined; }

  cancel = () => {
    const previous = this.active;
    this.active = undefined;
    previous?.abort();
  };

  async start<A, E>(task: Effect.Effect<A, E, R>, events: Completion<A>, policy: 'exclusive' | 'latest' = 'exclusive') {
    if (!this.open || (this.active && policy === 'exclusive')) return;
    const previous = this.active;
    // Reserve before evaluating even a synchronous first step (it may
    // synchronously dispatch another command or unmount the owner).
    const owner = this.active = new AbortController();
    previous?.abort();
    if (this.active !== owner) return;
    const exit = await this.execute(task, {signal: owner.signal});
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

// SDK adapters can own a slot without requiring a React mount.
export class TaskSlot extends CommandSlot<never> {
  constructor() {
    super(Effect.runPromiseExit);
    this.attach();
  }
}
