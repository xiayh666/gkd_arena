import {test, expect} from "@playwright/test";
import * as Effect from "effect/Effect";
import {loadLibrary, loadPage, nextRefresh} from "../../src/repository";
import {StoreTransport} from "../../src/transport";

function execute<A, E>(task: Effect.Effect<A, E, StoreTransport>, respond: (path: string) => unknown) {
  return Effect.runPromise(Effect.provideService(task, StoreTransport, {
    get: async path => Response.json(respond(path))
  }));
}

test("a complete list pins the first revision and preserves the query", async () => {
  const paths: string[] = [];
  const result = await execute(loadPage<string>("/api/v1/resources?q=arm", true), path => {
    paths.push(path);
    return paths.length === 1
      ? {revision: "r1", offset: 0, total: 3, items: ["a", "b"]}
      : {revision: "r1", offset: 2, total: 3, items: ["c"]};
  });
  expect(paths).toEqual(["/api/v1/resources?q=arm", "/api/v1/resources?q=arm&revision=r1&offset=2"]);
  expect(result.items).toEqual(["a", "b", "c"]);
});

test("a partial or mixed list never replaces the last complete snapshot", async () => {
  for (const change of [{revision: "r2"}, {offset: 0}, {total: 3}, {items: []}]) {
    let calls = 0;
    const result = execute(loadPage<string>("/api/v1/resources?revision=r1", true), () => {
      if (++calls > 2) throw Error("pagination did not stop");
      return calls === 1
        ? {revision: "r1", offset: 0, total: 2, items: ["a"]}
        : {revision: "r1", offset: 1, total: 2, items: ["b"], ...change};
    });
    await expect(result).rejects.toThrow("分页信息不一致");
    expect(calls).toBe(2);
  }
});

test("polling reuses a pinned snapshot until the selected revision changes", async () => {
  const paths: string[] = [];
  const respond = (path: string) => {
    paths.push(path);
    if (path.endsWith("/status")) return {current: "r2", revisions: [{id: "r1"}, {id: "r2"}]};
    const revision = path.endsWith("=r1") ? "r1" : "r2";
    return {revision, offset: 0, total: 1, items: [{id: "arm", requires: [], size: 25, file_count: 3}]};
  };
  const old = await execute(loadLibrary("r1"), respond);
  const again = await execute(loadLibrary("r1", old.snapshot), respond);
  const fallback = await execute(loadLibrary("missing", again.snapshot), respond);
  expect(again.snapshot).toBe(old.snapshot);
  expect(fallback.snapshot).toMatchObject({revision: "r2", files: 3, bytes: 25});
  expect(paths.filter(path => path.includes("resources"))).toEqual([
    "/api/v1/resources?limit=200&revision=r1", "/api/v1/resources?limit=200&revision=r2"
  ]);
});

test("leaving a hidden tab cancels the visibility listener", async () => {
  const page = Object.assign(new EventTarget(), {hidden: true});
  const controller = new AbortController();
  const pending = Effect.runPromiseExit(nextRefresh(page, 1), {signal: controller.signal});
  controller.abort();
  expect((await pending)._tag).toBe("Failure");
  const next = Effect.runPromise(nextRefresh(page, 1));
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  await next;
});
