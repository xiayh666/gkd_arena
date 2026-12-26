import * as Effect from 'effect/Effect';
import * as Equal from 'effect/Equal';
import {RevisionWriter} from './DraftWriter';
import type {Application} from './application';
import {observe as watchTask} from './tasks';
import {isConflict} from './http';

interface Versioned {revision: string}
type Pause = 'conflict' | 'failed' | 'pending';
export interface DraftSnapshot<D, A> {
  saved: D;
  draft: A;
  dirty: boolean;
  saving: boolean;
  blocked?: Pause;
  failure?: Error;
}

export interface DraftRules<D extends Versioned, A, R = never> {
  value(document: D): A;
  decode(raw: unknown): (Versioned & {value: A}) | undefined;
  encode(value: A): object;
  save(revision: string, draft: A): Effect.Effect<D, Error, R>;
  valid(value: A): boolean;
  same?(left: A, right: A): boolean;
  readOnly?: boolean;
  paused?: boolean;
  delay?: number;
  explicitRetry?: boolean;
  committed?(document: D): void;
  rejected?(error: Error): void;
}

export interface DraftStorage {
  get(): string | null;
  put(raw: string): void;
  remove(): void;
}

function restore<A>(raw: string | null, decode: DraftRules<Versioned, A>['decode']) {
  if (!raw) return;
  const input: unknown = JSON.parse(raw);
  const local = decode(input);
  if (!local) return;
  const pause = input && typeof input === 'object' && 'pause' in input ? input.pause : undefined;
  const blocked: Pause | undefined = pause === 'failed' || pause === 'conflict' || pause === 'pending' ? pause : undefined;
  return {...local, blocked};
}

// A scope owns one identity. Closing it stops the debounce and UI callbacks,
// but a submitted write still owns its acknowledgement and the next revision.
// An edit during a commit is never replaced by the normalized old response.
export function openRevision<D extends Versioned, A>(
  initial: D, rules: DraftRules<D, A>, storage: DraftStorage, publish: (value: DraftSnapshot<D, A>) => void,
) {
  return openRevisionIn(watchTask, initial, rules, storage, publish);
}

export function openRevisionIn<D extends Versioned, A, R>(
  watch: Application<R>['observe'], initial: D, rules: DraftRules<D, A, R>,
  storage: DraftStorage, publish: (value: DraftSnapshot<D, A>) => void,
) {
  return Effect.gen(function*() {
    const writer = new RevisionWriter(watch);
    let live = true, edited = false;
    let cancel: (() => void) | undefined;
    let saved = initial, revision = saved.revision, draft = rules.value(saved);
    let blocked: Pause | undefined, failure: Error | undefined;
    let stored: string | null = null;
    const same = (a: A, b: A) => rules.same ? rules.same(a, b) : Equal.equals(a, b);
    const dirty = () => !same(draft, rules.value(saved));

    function persist() {
      if (rules.readOnly) return;
      try {
        // Do not let a late receipt erase a newer editor's cached changes.
        if (storage.get() !== stored) return;
        if (!dirty() && !writer.busy) {
          if (stored !== null) storage.remove();
          stored = null;
          return;
        }
        const raw = JSON.stringify({...rules.encode(draft), revision, pause:blocked ?? (writer.busy ? 'pending' : undefined)});
        if (stored !== raw) storage.put(raw);
        stored = raw;
      } catch { /* A disabled or full browser store must not disable editing. */ }
    }

    if (!rules.readOnly) {
      try {
        stored = storage.get();
        const local = restore(stored, rules.decode);
        if (local && !same(local.value, draft)) {
          draft = local.value;
          revision = local.revision;
          blocked = revision === saved.revision ? local.blocked : 'conflict';
        } else if (local) persist();
      } catch { /* Ignore malformed or unavailable cache data. */ }
    }

    function report() {
      if (live) publish({saved, draft, dirty:dirty(), saving:writer.busy, blocked, failure});
    }
    const eligible = () => !rules.readOnly && !writer.busy && !blocked && dirty() && rules.valid(draft);
    function schedule() {
      cancel?.();
      cancel = undefined;
      if (live && !rules.paused && eligible()) cancel = writer.schedule(rules.delay ?? 650, flush);
    }
    function flush() {
      if (!eligible()) return;
      const sent = draft, expected = revision;
      writer.save({
        task: Effect.suspend(() => {
          persist();
          report();
          return rules.save(expected, sent);
        }),
        success(result) {
          saved = result;
          revision = result.revision;
          if (Equal.equals(draft, sent)) draft = rules.value(result);
          failure = blocked = undefined;
          if (live) rules.committed?.(result);
        },
        failure(error) {
          blocked = isConflict(error) ? 'conflict' : 'failed';
          failure = error;
          if (live) rules.rejected?.(error);
        },
        settled() {
          persist();
          report();
          schedule();
        },
      });
    }

    function change(next: A) {
      if (!live || rules.readOnly || Equal.equals(next, draft)) return;
      edited = true;
      draft = next;
      if (!dirty() && !writer.busy) {
        revision = saved.revision;
        blocked = failure = undefined;
      } else if (!rules.explicitRetry && blocked === 'failed') {
        blocked = failure = undefined;
      }
      persist();
      report();
      schedule();
    }
    function discard(latest: D) {
      if (writer.busy || !live) return;
      saved = latest;
      revision = latest.revision;
      draft = rules.value(latest);
      edited = false;
      blocked = failure = undefined;
      persist();
      report();
      schedule();
    }
    function retry(latest?: D) {
      if (writer.busy || !live || rules.readOnly) return;
      if (latest) {
        saved = latest;
        revision = latest.revision;
      }
      // Without an explicit replacement document a retry must still use
      // the original precondition, even after restoring an outdated draft.
      edited = true;
      blocked = failure = undefined;
      persist();
      report();
      flush();
    }
    function observe(next: D) {
      if (next.revision === saved.revision || writer.busy) return;
      if (!dirty() || same(draft, rules.value(next))) return discard(next);
      saved = next;
      blocked = 'conflict';
      persist();
      report();
      schedule();
    }
    function configure(next: DraftRules<D, A, R>) {
      const before = !rules.paused && eligible();
      rules = next;
      if (before !== (!rules.paused && eligible())) schedule();
    }

    yield* Effect.addFinalizer(() => Effect.sync(() => {
      live = false;
      writer.leave(() => {
        if (!edited) return;
        // A different editor can take over this draft while a write is in
        // flight. The receipt must not authorize our queued edits over it.
        try { if (storage.get() !== stored) return; }
        catch { /* Saving still works without a browser store. */ }
        flush();
      });
    }));
    report();
    schedule();
    const modify = (f: (previous: A) => A) => change(f(draft));
    return {change, modify, discard, retry, observe, configure};
  });
}
