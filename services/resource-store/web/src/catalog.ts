import { useEffect, useRef, useState } from "react";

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

async function loadPage<T>(path: string, signal: AbortSignal, all: boolean) {
  const result = await get<Page<T>>(path, signal);
  if (all && result.items.length < result.total) {
    const url = new URL(path, location.origin);
    url.searchParams.set("revision", result.revision);
    while (result.items.length < result.total && !signal.aborted) {
      url.searchParams.set("offset", String(result.items.length));
      const page = await get<Page<T>>(url.pathname + url.search, signal);
      if (!page.items.length) break;
      result.items.push(...page.items);
    }
  }
  return result;
}

async function loadSnapshot(revision: string, signal: AbortSignal): Promise<Snapshot> {
  const packs = revision ?
    (await loadPage<Pack>("/api/v1/resources?limit=200&revision=" + revision, signal, true)).items : [];
  return {
    revision, packs, byId: new Map(packs.map(pack => [pack.id, pack])),
    bytes: packs.reduce((sum, p) => sum + p.size, 0),
    files: packs.reduce((sum, p) => sum + p.file_count, 0)
  };
}

export function usePage<T>(path: string, delay = 0, all = false) {
  const [result, setResult] = useState<{ path: string; data?: Page<T>; failed?: boolean }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let alive = true;
    const timer = window.setTimeout(() => controller.abort(), 15000);
    const start = window.setTimeout(() => {
      loadPage<T>(path, controller.signal, all).then(data => {
        if (alive) setResult({ data, path });
      }).catch(() => { if (alive) setResult({ failed: true, path }); })
        .finally(() => window.clearTimeout(timer));
    }, delay);
    return () => {
      alive = false;
      window.clearTimeout(start);
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [path, retry, all]);
  return {
    data: result?.path === path ? result.data : undefined,
    failed: result?.path === path && result.failed,
    retry: () => { setResult(undefined); setRetry(i => i + 1); }
  };
}

export async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

type Library = { status: Status; snapshot: Snapshot; requested: string };
export function useLibrary(requested: string) {
  const [data, setData] = useState<Library>();
  const [offline, setOffline] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const cache = useRef<Snapshot>();

  useEffect(() => {
    let stopped = false;
    let pending: AbortController | undefined;
    async function load(manual = false) {
      if (pending || (!manual && document.hidden)) return;
      const controller = new AbortController();
      pending = controller;
      const timer = window.setTimeout(() => controller.abort(), 15_000);
      if (manual) setRefreshing(true);
      try {
        const status = await get<Status>("/api/v1/status", controller.signal);
        const revision = status.revisions.some(r => r.id === requested) ? requested : status.current;
        let snapshot = cache.current;
        if (!snapshot || snapshot.revision !== revision || manual) {
          snapshot = await loadSnapshot(revision, controller.signal);
        }
        if (!stopped) {
          cache.current = snapshot;
          setData({ status, snapshot, requested });
          setOffline(false);
        }
      } catch {
        if (!stopped) setOffline(true);
      } finally {
        window.clearTimeout(timer);
        pending = undefined;
        if (!stopped) setRefreshing(false);
      }
    }
    const poll = () => void load();
    void load(true);
    const interval = window.setInterval(poll, 10_000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      stopped = true;
      pending?.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [requested, refresh]);

  return { data: data?.requested === requested ? data : undefined, offline, refreshing,
    reload: () => setRefresh(n => n + 1) };
}
