import {test, expect} from "@playwright/test";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import {files, packs} from "../../src/contracts";
import {loadLibrary, loadPage, nextRefresh} from "../../src/repository";
import {StoreTransport} from "../../src/transport";

const strings = {item: S.String, belongsTo: () => true};
const metadata = {limit: 200, facets: {formats: []}};
const status = {
  state: "ready", current: "r2", started: "2026-12-26",
  revisions: ["r1", "r2"].map(id => ({id, published: "2026-12-26", packages: 1})),
  objects: 3, unavailable: 0, bytes: 25, disk: {total: 1000, available: 500, reserve: 0},
  active: 0, limit: 5, downloads: 0, sent: 0
};
function arm(revision: string) {
  const url = "/api/v1/resources/arm", query = "?revision=" + revision;
  return {
    id: "arm", name: "Arm", version: "1", category: "robots", description: "", icon: "",
    series: "arm", tags: [], formats: ["OBJ"], requires: [], size: 25, file_count: 3,
    url: url + query, files_url: url + "/files" + query, download_url: url + "/download" + query
  };
}

function execute<A, E>(task: Effect.Effect<A, E, StoreTransport>, respond: (path: string) => unknown) {
  return Effect.runPromise(Effect.provideService(task, StoreTransport, {
    get: async path => Response.json(respond(path))
  }));
}

test("a complete list pins the first revision and preserves the query", async () => {
  const paths: string[] = [];
  const result = await execute(loadPage(strings, "/api/v1/resources?q=arm", true), path => {
    paths.push(path);
    return paths.length === 1
      ? {...metadata, revision: "r1", offset: 0, total: 3, items: ["a", "b"]}
      : {...metadata, revision: "r1", offset: 2, total: 3, items: ["c"]};
  });
  expect(paths).toEqual(["/api/v1/resources?q=arm", "/api/v1/resources?q=arm&revision=r1&offset=2"]);
  expect(result.items).toEqual(["a", "b", "c"]);
});

test("a partial or mixed list never replaces the last complete snapshot", async () => {
  for (const change of [{revision: "r2"}, {offset: 0}, {total: 3}, {items: []}]) {
    let calls = 0;
    const result = execute(loadPage(strings, "/api/v1/resources?revision=r1", true), () => {
      if (++calls > 2) throw Error("pagination did not stop");
      return calls === 1
        ? {...metadata, revision: "r1", offset: 0, total: 2, items: ["a"]}
        : {...metadata, revision: "r1", offset: 1, total: 2, items: ["b"], ...change};
    });
    await expect(result).rejects.toThrow("分页信息不一致");
    expect(calls).toBe(2);
  }
});

test("polling reuses a pinned snapshot until the selected revision changes", async () => {
  const paths: string[] = [];
  const respond = (path: string) => {
    paths.push(path);
    if (path.endsWith("/status")) return status;
    const revision = path.endsWith("=r1") ? "r1" : "r2";
    return {...metadata, revision, offset: 0, total: 1, items: [arm(revision)]};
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

test("a package from another revision cannot publish its download links", async () => {
  const query = loadPage(packs, "/api/v1/resources?revision=r1");
  await expect(execute(query, () => ({
    ...metadata, revision:"r1", offset:0, total:1, items:[arm("r2")]
  }))).rejects.toMatchObject({_tag:"StoreError", reason:"revision"});
});

test("missing fields and incorrectly typed files fail at the store boundary", async () => {
  await expect(execute(loadLibrary(""), () => ({...status, disk:null})))
    .rejects.toMatchObject({_tag:"StoreError", reason:"format"});
  await expect(execute(loadPage(files, "/api/v1/files"), () => ({
    ...metadata, revision:"r1", offset:0, total:1, items:[arm("r1")]
  }))).rejects.toMatchObject({_tag:"StoreError", reason:"format"});
});

test("the service cannot replace the selected list with an incomplete snapshot", async () => {
  const query = loadLibrary("r1");
  for (const items of [[], [arm("r1"), arm("r1")], [{...arm("r1"), requires:["unknown"]}]]) {
    await expect(execute(query, path => path.endsWith("/status") ? status : {
      ...metadata, revision:"r1", offset:0, total:items.length, items
    })).rejects.toMatchObject({_tag:"StoreError", reason:"revision"});
  }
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
