import {expect, test} from "@playwright/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import {Catalog, StoreVisibility} from "../../src/application/catalog";
import {Notices, Preferences, PreferenceStorage} from "../../src/application/preferences";
import {Clipboard, launchStore, storeLayer} from "../../src/application/store";
import {StoreTransport} from "../../src/transport";
import {gate} from "./fixtures";

const filters = {query: "arm", category: "", formats: ["OBJ"], tags: [], files: true};

function ports(get: (path: string, signal: AbortSignal) => Promise<Response>, blocked = false) {
  const saved = new Map<string, string>([
    ["resource-store:favorites", JSON.stringify(["tool", 12, "tool"])],
    ["resource-store:saved-filters", JSON.stringify([null, {...filters, name: "arm"}, {...filters, name: 3}])]
  ]);
  return Layer.mergeAll(
    Layer.succeed(StoreTransport, {get}),
    Layer.succeed(StoreVisibility, {nextRefresh: Effect.never}),
    Layer.succeed(Clipboard, {write: () => Effect.void}),
    Layer.succeed(PreferenceStorage, {
      read: key => saved.get(key) ?? null,
      write: (key, value) => {
        if (blocked) throw Error("unavailable");
        saved.set(key, value);
      }
    })
  );
}

test("blocked storage retains in-memory preferences and never emits a durable success notice", async () => {
  const app = storeLayer(ports(async () => new Response(), true));
  await Effect.runPromise(Effect.provide(Effect.gen(function*() {
    const preferences = yield* Preferences;
    const notices = yield* Notices;
    expect(yield* preferences.snapshot).toEqual({favorites: ["tool"], presets: [{...filters, name: "arm"}]});
    yield* preferences.toggle("tool");
    yield* preferences.save(" more ", filters);
    yield* preferences.save("more", filters);
    yield* preferences.remove("arm");
    expect(yield* preferences.snapshot).toEqual({favorites: [], presets: [{...filters, name: "more"}]});
    const messages = yield* notices.snapshot;
    expect(messages.map(item => item.severity)).toEqual(["warning", "warning"]);
    yield* notices.dismiss(messages[0].id);
    yield* notices.dismiss(messages[0].id);
    expect(yield* notices.snapshot).toEqual([messages[1]]);
  }), app));
});

test("one runtime serves independent readers and interrupts all remaining requests when disposed", async () => {
  const first = gate<AbortSignal>(), second = gate<AbortSignal>();
  const errors: unknown[] = [];
  const runtime = launchStore(ports(async (path, signal) => {
    if (path.endsWith("/a")) first.resolve(signal);
    else second.resolve(signal);
    return new Promise<Response>(() => {});
  }), error => errors.push(error));
  const open = (path: string) => runtime.observe(Effect.scoped(Effect.gen(function*() {
    const catalog = yield* Catalog;
    const request = yield* catalog.request(path);
    yield* request.refresh;
    yield* Stream.runDrain(request.changes);
  })));
  const stop = open("/api/v1/a");
  open("/api/v1/b");
  try {
    const [a, b] = await Promise.all([first.promise, second.promise]);
    const cancelled = new Promise<void>(resolve => a.addEventListener("abort", () => resolve(), {once: true}));
    stop();
    await cancelled;
    expect(b.aborted).toBe(false);
    await runtime.dispose();
    expect(b.aborted).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await runtime.dispose();
  }
});
