import * as Effect from 'effect/Effect';
import type {Application} from './application';
import {observe} from './tasks';

interface Save<A, R> {
  task: Effect.Effect<A, Error, R>;
  success: (value: A) => void;
  failure: (error: Error) => void;
  settled: () => void;
}

/** An editor can debounce a decision to save, but may never cancel an
 * already submitted revision and replay it with a different body. On exit
 * take one final snapshot after any in-flight commit has supplied its revision. */
export class RevisionWriter<R> {
  constructor(private readonly watch: Application<R>['observe']) {}
  private timer?: () => void;
  private afterCommit?: () => void;
  private pending = false;

  get busy() { return this.pending; }

  schedule(delay: number, flush: () => void) {
    this.timer?.();
    const timer = this.watch(Effect.delay(Effect.sync(() => {
      this.timer = undefined;
      flush();
    }), delay), {success: () => {}, failure: error => { throw error; }});
    this.timer = timer;
    return () => {
      if (this.timer === timer) this.timer = undefined;
      timer();
    };
  }

  leave(flush: () => void) {
    this.timer?.();
    this.timer = undefined;
    if (this.pending) this.afterCommit = flush;
    else flush();
  }

  save<A>({task, success, failure, settled}: Save<A, R>) {
    if (this.pending) return;
    this.pending = true;
    const finish = (committed: boolean) => {
      const next = this.afterCommit;
      this.afterCommit = undefined;
      this.pending = false;
      settled();
      if (committed) next?.();
    };
    this.watch(task, {
      success(value) { try { success(value); } finally { finish(true); } },
      failure(error) { try { failure(error); } finally { finish(false); } },
    });
  }
}

export class DraftWriter extends RevisionWriter<never> {
  constructor() { super(observe); }
}
