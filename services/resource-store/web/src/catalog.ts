import { useEffect, useState } from "react";
import * as Effect from "effect/Effect";
import { loadPage, watchLibrary, type Library } from "./repository";
import { observe } from "./transport";

export type FileEntry = {
  name: string; filename: string; size: number; sha256: string; format: string;
  group: string; resource: string; resource_name: string; version: string; download_url: string;
};
export type Pack = {
  id: string; name: string; version: string; category: string; description: string; icon: string;
  requires: string[]; tags: string[]; formats: string[]; size: number; file_count: number;
  url: string; download_url: string; files_url: string; match?: FileEntry; series: string;
};
export type Page<T> = {
  revision: string; items: T[]; limit: number; offset: number; total: number;
  facets: { categories?: string[]; formats: string[]; groups?: string[]; tags?: string[] };
};
export type Revision = { id: string; published: string; packages: number };
export type Status = {
  state: "ready" | "empty" | "degraded";
  current: string;
  started: string;
  revisions: Revision[];
  objects: number; unavailable: number; bytes: number;
  disk: { total: number; available: number; reserve: number };
  active: number; limit: number; downloads: number; sent: number;
};
export type Snapshot = {
  revision: string;
  packs: Pack[];
  byId: Map<string, Pack>;
  bytes: number;
  files: number;
};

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

export function usePage<T>(path: string, delay = 0, all = false) {
  const [result, setResult] = useState<{ path: string; data?: Page<T>; failed?: boolean }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!path) return;
    const task = Effect.delay(Effect.timeout(loadPage<T>(path, all), 15_000), delay);
    return observe(task, data => setResult({data, path}), () => setResult({failed: true, path}));
  }, [path, delay, retry, all]);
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
    setOffline(false);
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
