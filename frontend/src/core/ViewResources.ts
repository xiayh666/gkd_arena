import type * as Effect from 'effect/Effect';
import type {Application} from './application';

// A view can change its inputs while a frame is being prepared. Count only
// current owners, so an old request can neither block nor publish a new view.
export class ViewResources<K, R = never> {
  private readonly pending = new Map<K, {cancel: () => void}>();
  private readonly failed = new Set<K>();

  constructor(private readonly consume: Application<R>['consume'], private readonly changed?: (pending: number) => void) {}

  get ready() { return !this.pending.size && !this.failed.size; }

  load<A, E>(key: K, task: Effect.Effect<A, E, R>, attach: (value: A) => void, report: (error: Error) => void) {
    this.drop(key);
    const owner = {cancel: () => {}};
    this.pending.set(key, owner);
    this.changed?.(this.pending.size);
    const finish = (error?: Error) => {
      if (this.pending.get(key) !== owner) return;
      this.pending.delete(key);
      if (error) this.failed.add(key);
      this.changed?.(this.pending.size);
      if (error) report(error);
    };
    owner.cancel = this.consume(task, value => {
      if (this.pending.get(key) !== owner) return;
      attach(value);
      finish();
    }, finish);
    if (this.pending.get(key) !== owner) owner.cancel();
  }

  drop(key: K) {
    this.failed.delete(key);
    const owner = this.pending.get(key);
    if (!owner) return;
    this.pending.delete(key);
    owner.cancel();
    this.changed?.(this.pending.size);
  }

  clear() {
    this.failed.clear();
    for (const key of this.pending.keys()) this.drop(key);
  }
}
