import { useMemo } from "react";
import * as Effect from "effect/Effect";
import { Catalog } from "./application/catalog";
import { useQuery } from "./useStore";

import type {Collection, Pack, Snapshot, FileEntry} from "./contracts";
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
  const open = useMemo(() => path ? Effect.flatMap(Catalog, catalog => catalog.page(source, path, delay, all))
    : undefined, [source, path, delay, all]);
  const {data, error, retry} = useQuery(open);
  return {data, failed: !!error, retry};
}

export function useLibrary(requested: string) {
  const open = useMemo(() => Effect.flatMap(Catalog, catalog => catalog.library(requested)), [requested]);
  const {data, error, pending, retry} = useQuery(open);
  return {data, offline: !!error, refreshing: pending, reload: retry};
}
