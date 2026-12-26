import {expect, test} from "@playwright/test";
import * as Effect from "effect/Effect";
import {Catalog} from "../../src/application/catalog";
import type {PreviewTarget} from "../../src/application/preview";
import type {FileEntry} from "../../src/contracts";
import {gate, until, usingCatalog} from "./fixtures";

const file: FileEntry = {
  name: "arm", filename: "arm.obj", size: 3, sha256: "a".repeat(64), format: "OBJ", group: "",
  resource: "arm", resource_name: "Arm", version: "1", download_url: "/api/v1/resources/arm/files/arm.obj?revision=r1"
};

function target(events: string[], decode: PreviewTarget<string>["decode"]): PreviewTarget<string> {
  const surface = {
    attach: (name: string) => {
      events.push("attach " + name);
      if (name === "empty") throw Error("Empty model");
    },
    reset: () => { events.push("reset"); }
  };
  return {
    open: Effect.acquireRelease(
      Effect.sync(() => { events.push("open"); return surface; }),
      () => Effect.sync(() => { events.push("close"); })
    ),
    decode, release: model => { events.push("dispose " + model); }
  };
}

test("a late decode releases the model once without delaying canvas teardown", async () => {
  const events: string[] = [];
  const started = gate<void>(), pending = gate<string>(), disposed = gate<void>();
  const renderer = target(events, () => {
    started.resolve();
    return pending.promise;
  });
  const release = renderer.release;
  renderer.release = value => { release(value); disposed.resolve(); };
  const run = usingCatalog(async () => new Response("abc"));
  await run(Effect.gen(function*() {
    const catalog = yield* Catalog;
    yield* catalog.preview(file, renderer);
    yield* Effect.promise(() => started.promise);
  }));
  expect(events).toEqual(["open", "close"]);
  pending.resolve("late");
  await disposed.promise;
  expect(events).toEqual(["open", "close", "dispose late"]);
});

test("size errors and renderer errors clean up before retry, then keep the successful preview alive", async () => {
  const events: string[] = [];
  let reads = 0;
  const run = usingCatalog(async path => {
    expect(path).toBe(file.download_url);
    return new Response(++reads === 1 ? "bad length" : "abc");
  });
  const renderer = target(events, async (bytes, format) => {
    events.push("decode " + format + " " + bytes.byteLength);
    return reads === 2 ? "empty" : "arm";
  });
  const reset = await run(Effect.gen(function*() {
    const catalog = yield* Catalog;
    const query = yield* catalog.preview(file, renderer);
    const first = yield* until(query, value => !!value.error);
    expect(first.error?.reason).toBe("size");
    expect(events).toEqual(["open", "close"]);
    yield* query.refresh;
    yield* until(query, value => value.error?.reason === "model");
    expect(events.slice(2)).toEqual(["open", "decode OBJ 3", "attach empty", "dispose empty", "close"]);
    yield* query.refresh;
    const ready = yield* until(query, value => !!value.data);
    ready.data!.reset();
    expect(events.slice(-4)).toEqual(["open", "decode OBJ 3", "attach arm", "reset"]);
    return ready.data!.reset;
  }));
  reset();
  expect(events.slice(-2)).toEqual(["dispose arm", "close"]);
});
