import * as Effect from "effect/Effect";
import {page, packs as resources, status as statusSchema,
  type Collection, type FileEntry, type Page, type Snapshot, type Status} from "./contracts";
import {checked, json, read, StoreError} from "./transport";

const invalid = () => Effect.fail(new StoreError({reason:"revision", message:"资源清单版本或分页信息不一致"}));

export function loadPage<T>(source: Collection<T>, path: string, all = false) {
  const schema = page(source.item);
  return Effect.gen(function*() {
    const url = new URL(path, "https://store.invalid");
    const first = yield* json(path, schema);
    const revision = url.searchParams.get("revision") || first.revision;
    const offset = Number(url.searchParams.get("offset") || 0);
    const valid = (page: Page<T>, start: number) =>
      page.revision === revision && page.offset === start && page.total === first.total &&
      page.limit === first.limit && page.items.length <= page.limit &&
      page.items.every(item => source.belongsTo(item, revision)) &&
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
      const page = yield* json(url.pathname + url.search, schema);
      if (!valid(page, start)) return yield* invalid();
      items.push(...page.items);
    }
    return {...first, items};
  });
}

function snapshotFor(revision: string) {
  return Effect.gen(function*() {
    const packs = revision ? (yield* loadPage(resources,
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
    const status = yield* json("/api/v1/status", statusSchema);
    const revisions = new Map(status.revisions.map(r => [r.id, r]));
    if (revisions.size !== status.revisions.length || (status.current && !revisions.has(status.current)) ||
        (status.state === "ready" && !status.current)) return yield* invalid();
    const revision = revisions.has(requested) ? requested : status.current;
    const snapshot = cached?.revision === revision ? cached : yield* snapshotFor(revision);
    if (revision && revisions.get(revision)?.packages !== snapshot.packs.length) return yield* invalid();
    return {status, snapshot, requested};
  });
}

export const previewBytes = Effect.fn("Store.previewBytes")(function*(file: FileEntry) {
  const data = yield* checked(file.download_url, reply => reply.arrayBuffer());
  if (data.byteLength !== file.size)
    return yield* Effect.fail(new StoreError({reason:"size", message:"预览模型大小与清单不一致"}));
  return data;
});

export const tryRequest = (path: string) => Effect.timeout(Effect.suspend(() => {
  const start = performance.now();
  return read(path, async res => {
    const body = JSON.stringify(await res.json(), null, 2);
    return {
      ok: res.ok, status: "HTTP " + res.status + " · " + Math.round(performance.now() - start) + " ms",
      body: body.length > 10000 ? body.slice(0, 10000) + "\n… 仅显示前 10,000 个字符" : body
    };
  });
}), 15_000);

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
