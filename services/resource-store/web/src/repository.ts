import * as Effect from "effect/Effect";
import type {Page, Pack, Snapshot, Status} from "./catalog";
import {checked} from "./transport";

const json = <T>(path: string) => checked<T>(path, response => response.json());
const invalid = () => Effect.fail(Error("资源清单版本或分页信息不一致"));

export function loadPage<T>(path: string, all = false) {
  return Effect.gen(function*() {
    const url = new URL(path, "https://store.invalid");
    const first = yield* json<Page<T>>(path);
    const revision = url.searchParams.get("revision") || first.revision;
    const offset = Number(url.searchParams.get("offset") || 0);
    const valid = (page: Page<T>, start: number) =>
      page.revision === revision && page.offset === start && page.total === first.total &&
      Number.isSafeInteger(page.total) && page.total >= 0 && Array.isArray(page.items) &&
      (start >= page.total ? page.items.length === 0 :
        page.items.length > 0 && start + page.items.length <= page.total);
    if (!valid(first, offset)) return yield* invalid();
    if (!all || first.items.length + offset >= first.total) return first;
    if (!revision) return yield* invalid();
    const items = first.items.slice();
    url.searchParams.set("revision", revision);
    while (offset + items.length < first.total) {
      const start = offset + items.length;
      url.searchParams.set("offset", String(start));
      const page = yield* json<Page<T>>(url.pathname + url.search);
      if (!valid(page, start)) return yield* invalid();
      items.push(...page.items);
    }
    return {...first, items};
  });
}

function snapshotFor(revision: string) {
  return Effect.gen(function*() {
    const packs = revision ? (yield* loadPage<Pack>(
      "/api/v1/resources?limit=200&revision=" + encodeURIComponent(revision), true)).items : [];
    const byId = new Map(packs.map(pack => [pack.id, pack]));
    if (byId.size !== packs.length || packs.some(p => !Array.isArray(p.requires) || p.requires.some(id => !byId.has(id))))
      return yield* invalid();
    return {
      revision, packs, byId,
      bytes: packs.reduce((sum, p) => sum + p.size, 0),
      files: packs.reduce((sum, p) => sum + p.file_count, 0)
    };
  });
}

export type Library = { status: Status; snapshot: Snapshot; requested: string };

export function loadLibrary(requested: string, cached?: Snapshot) {
  return Effect.gen(function*() {
    const status = yield* json<Status>("/api/v1/status");
    const revision = status.revisions.some(r => r.id === requested) ? requested : status.current;
    const snapshot = cached?.revision === revision ? cached : yield* snapshotFor(revision);
    return {status, snapshot, requested};
  });
}

// Wake early when a hidden tab becomes visible. There is only one loop, so
// the timer and visibility event can never initiate overlapping refreshes.
export function nextRefresh(page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">, ms = 10_000) {
  const visible = Effect.callback<void>(resume => {
    const listener = () => {
      if (page.hidden) return;
      page.removeEventListener("visibilitychange", listener);
      resume(Effect.void);
    };
    page.addEventListener("visibilitychange", listener);
    return Effect.sync(() => page.removeEventListener("visibilitychange", listener));
  });
  return Effect.gen(function*() {
    if (!page.hidden) yield* Effect.raceFirst(Effect.sleep(ms), visible);
    if (page.hidden) yield* visible;
  });
}

export function watchLibrary(requested: string, changed: (value?: Library) => void) {
  return Effect.suspend(() => {
    let cached: Snapshot | undefined;
    return Effect.forever(Effect.gen(function*() {
      yield* Effect.match(Effect.timeout(loadLibrary(requested, cached), 15_000), {
        onSuccess: value => { cached = value.snapshot; changed(value); },
        onFailure: () => changed()
      });
      yield* nextRefresh(document);
    }));
  });
}
