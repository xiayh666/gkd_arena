import { useEffect, useState } from "react";
import * as Effect from "effect/Effect";
import { loadPage, watchLibrary, type Library } from "./repository";
import { observe } from "./transport";

import type {Collection, Page, Pack, Snapshot, FileEntry} from "./contracts";
export {files, packs, type FileEntry, type Page, type Pack, type Snapshot, type Revision, type Status} from "./contracts";

export const count = (n: number) => n.toLocaleString("zh-CN");
export const date = (value: string) => new Date(value).toLocaleString("zh-CN", { hour12: false });
export function size(n: number) {
  let unit = 0;
  while (n >= 1024 && unit < 5) { n /= 1024; unit++; }
  const digits = unit >= 3 ? 2 : unit === 0 ? 0 : 1;
  return n.toLocaleString("zh-CN", { maximumFractionDigits: digits }) + " " +
    ["B", "KiB", "MiB", "GiB", "TiB", "PiB"][unit];
}

export const absolute = (path: string) => new URL(path, location.origin).href;
export const browseURL = (revision: string) => "/api/v1/index.json?revision=" + revision;
export const previewable = (file: FileEntry) => ["GLB", "STL", "OBJ"].includes(file.format);

export function withDependencies(pack: Pack, snapshot: Snapshot) {
  const selected = new Set<Pack>();
  const stack = [pack];
  while (stack.length) {
    const item = stack.pop()!;
    if (selected.has(item)) continue;
    selected.add(item);
    for (const id of item.requires) stack.push(snapshot.byId.get(id)!);
  }
  return Array.from(selected);
}

export function usePage<T>(source: Collection<T>, path: string, delay = 0, all = false) {
  const [result, setResult] = useState<{ path: string; data?: Page<T>; failed?: boolean }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!path) return;
    const task = Effect.delay(Effect.timeout(loadPage(source, path, all), 15_000), delay);
    return observe(task, data => setResult({data, path}), () => setResult({failed: true, path}));
  }, [source, path, delay, retry, all]);
  return {
    data: result?.path === path ? result.data : undefined,
    failed: result?.path === path && result.failed,
    retry: () => { setResult(undefined); setRetry(i => i + 1); }
  };
}

export function useLibrary(requested: string) {
  const [data, setData] = useState<Library>();
  const [offline, setOffline] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    setRefreshing(true);
    // The cached snapshot can remain visible while retrying. Only a successful
    // refresh confirms that its status is current again.
    const update = (value?: Library) => {
      if (value) setData(value);
      setOffline(!value);
      setRefreshing(false);
    };
    return observe(watchLibrary(requested, update), () => {}, () => update());
  }, [requested, refresh]);

  return { data: data?.requested === requested ? data : undefined, offline, refreshing,
    reload: () => setRefresh(n => n + 1) };
}
