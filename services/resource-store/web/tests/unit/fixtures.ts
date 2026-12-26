import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {TestClock} from "effect/testing";
import {Catalog, catalogLayer, StoreVisibility} from "../../src/application/catalog";
import type {Query, Result} from "../../src/application/query";
import {StoreTransport} from "../../src/transport";

export const metadata = {limit: 200, facets: {formats: []}};
export const status = {
  state: "ready", current: "r2", started: "2026-12-26",
  revisions: ["r1", "r2"].map(id => ({id, published: "2026-12-26", packages: 1})),
  objects: 3, unavailable: 0, bytes: 25, disk: {total: 1000, available: 500, reserve: 0},
  active: 0, limit: 5, downloads: 0, sent: 0
};
export function arm(revision: string) {
  const url = "/api/v1/resources/arm", query = "?revision=" + revision;
  return {
    id: "arm", name: "Arm", version: "1", category: "robots", description: "", icon: "",
    series: "arm", tags: [], formats: ["OBJ"], requires: [], size: 25, file_count: 3,
    url: url + query, files_url: url + "/files" + query, download_url: url + "/download" + query
  };
}

export const collection = (revision: string) => ({
  ...metadata, revision, offset: 0, total: 1, items: [arm(revision)]
});
export function gate<A>() {
  let resolve!: (value: A) => void;
  const promise = new Promise<A>(done => { resolve = done; });
  return {resolve, promise};
}
export function usingCatalog(get: (path: string, signal: AbortSignal) => Promise<Response>,
                             nextRefresh: Effect.Effect<void> = Effect.never) {
  const host = Layer.merge(Layer.succeed(StoreTransport, {get}), Layer.succeed(StoreVisibility, {nextRefresh}));
  const layer = Layer.provide(catalogLayer, host);
  return <A>(test: Effect.Effect<A, never, Catalog | Scope.Scope>) =>
    Effect.runPromise(Effect.scoped(test).pipe(Effect.provide(layer), Effect.provide(TestClock.layer())));
}

export function until<A>(query: Query<A>, matches: (result: Result<A>) => boolean) {
  return Effect.map(Stream.runHead(Stream.filter(query.changes, matches)), value => Option.getOrThrow(value));
}
