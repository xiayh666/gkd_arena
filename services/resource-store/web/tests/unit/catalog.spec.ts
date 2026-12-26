import {expect, test} from "@playwright/test";
import * as Effect from "effect/Effect";
import {TestClock} from "effect/testing";
import {Catalog} from "../../src/application/catalog";
import {packs} from "../../src/contracts";
import {collection, gate, status, until, usingCatalog} from "./fixtures";

test("a retry retains the last complete snapshot and its offline error until a successful status check", async () => {
  const retry = gate<Response>();
  let checks = 0, lists = 0;
  const run = usingCatalog(async path => {
    if (path.endsWith("/status")) {
      checks++;
      if (checks === 2) return new Response(null, {status: 503});
      if (checks === 3) return retry.promise;
      return Response.json(status);
    }
    lists++;
    return Response.json(collection("r2"));
  });
  await run(Effect.gen(function*() {
    const catalog = yield* Catalog;
    const query = yield* catalog.library("");
    const first = yield* until(query, value => !!value.data);
    yield* query.refresh;
    const offline = yield* until(query, value => !!value.error);
    expect(offline.error).toMatchObject({reason: "http", status: 503});
    expect(offline.data).toBe(first.data);
    yield* query.refresh;
    const pending = yield* until(query, value => value.pending);
    expect(pending.error).toBe(offline.error);
    expect(pending.data).toBe(first.data);
    yield* query.refresh;
    retry.resolve(Response.json(status));
    const recovered = yield* until(query, value => !value.pending && !value.error);
    expect(recovered.data?.snapshot).toBe(first.data?.snapshot);
    expect(checks).toBe(3);
    expect(lists).toBe(1);
  }));
});

test("leaving a revision interrupts its pending list and never publishes it in the next selection", async () => {
  const pending = gate<Response>(), started = gate<AbortSignal>();
  const run = usingCatalog(async (path, signal) => {
    if (path.endsWith("/status")) return Response.json(status);
    if (path.endsWith("=r1")) {
      started.resolve(signal);
      return pending.promise;
    }
    return Response.json(collection("r2"));
  });
  await run(Effect.gen(function*() {
    const catalog = yield* Catalog;
    const signal = yield* Effect.scoped(Effect.gen(function*() {
      yield* catalog.library("r1");
      return yield* Effect.promise(() => started.promise);
    }));
    expect(signal.aborted).toBe(true);
    const current = yield* catalog.library("");
    expect((yield* current.snapshot).data).toBeUndefined();
    const loaded = yield* until(current, value => !!value.data);
    pending.resolve(Response.json(collection("r1")));
    yield* Effect.yieldNow;
    expect(loaded.data?.snapshot.revision).toBe("r2");
    expect((yield* current.snapshot).data).toBe(loaded.data);
  }));
});

test("a visibility wake and manual refresh share one reader, then release it with the selection", async () => {
  let wake!: () => void;
  let listeners = 0, calls = 0;
  const waiting = gate<Response>();
  const ready = gate<void>();
  const visibility = Effect.callback<void>(resume => {
    listeners++;
    wake = () => { listeners--; resume(Effect.void); };
    ready.resolve();
    return Effect.sync(() => { listeners--; });
  });
  const run = usingCatalog(async path => {
    if (!path.endsWith("/status")) return Response.json(collection("r2"));
    return ++calls === 1 ? Response.json(status) : waiting.promise;
  }, visibility);
  await run(Effect.gen(function*() {
    const catalog = yield* Catalog;
    const query = yield* catalog.library("");
    yield* Effect.promise(() => ready.promise);
    wake();
    yield* query.refresh;
    yield* until(query, value => value.pending);
    yield* query.refresh;
    waiting.resolve(Response.json({...status, active: 2}));
    yield* until(query, value => value.data?.status.active === 2);
    expect(calls).toBe(2);
  }));
  expect(listeners).toBe(0);
});

test("debounced searches expire on selection changes and request previews run only on command", async () => {
  const paths: string[] = [];
  const run = usingCatalog(async path => {
    paths.push(path);
    return Response.json(path.endsWith("/status") ? status : collection("r1"));
  });
  await run(Effect.gen(function*() {
    const catalog = yield* Catalog;
    yield* Effect.scoped(Effect.gen(function*() {
      yield* catalog.page(packs, "/api/v1/resources?q=a", 180, true);
      yield* TestClock.adjust(100);
    }));
    const request = yield* catalog.request("/api/v1/status");
    const results = yield* catalog.page(packs, "/api/v1/resources?q=arm", 180, true);
    yield* TestClock.adjust(179);
    expect(paths).toEqual([]);
    yield* TestClock.adjust(1);
    const page = yield* until(results, value => !value.pending);
    expect(page.data?.items[0].id).toBe("arm");
    expect(paths).toEqual(["/api/v1/resources?q=arm"]);
    yield* request.refresh;
    const response = yield* until(request, value => !!value.data);
    expect(response.data?.status).toContain("HTTP 200");
    expect(paths).toEqual(["/api/v1/resources?q=arm", "/api/v1/status"]);
  }));
});

test("the query deadline aborts a stalled transport and allows a fresh attempt", async () => {
  const started = gate<AbortSignal>();
  let attempts = 0;
  const run = usingCatalog(async (_, signal) => {
    if (++attempts === 1) {
      started.resolve(signal);
      return new Promise<Response>(() => {});
    }
    return Response.json(collection("r2"));
  });
  await run(Effect.gen(function*() {
    const catalog = yield* Catalog;
    const query = yield* catalog.page(packs, "/api/v1/resources", 0, false);
    const signal = yield* Effect.promise(() => started.promise);
    yield* TestClock.adjust(15_000);
    const failed = yield* until(query, value => !!value.error);
    expect(failed.error?.reason).toBe("timeout");
    expect(signal.aborted).toBe(true);
    yield* query.refresh;
    expect((yield* until(query, value => !!value.data)).error).toBeUndefined();
  }));
});
