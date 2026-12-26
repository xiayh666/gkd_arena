import * as S from "effect/Schema";

// Public shapes emitted by internal/web. Keep this entry independent of
// React so service reads and the UI share one source of truth.
const text = S.String;
const id = text.check(S.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/));
const count = S.Int.check(S.isGreaterThanOrEqualTo(0));
const names = S.mutable(S.Array(text));
const link = text.check(S.isStartingWith("/api/v1/resources/"));

export const file = S.Struct({
  name: text, filename: S.NonEmptyString, size: count,
  sha256: text.check(S.isPattern(/^[0-9a-f]{64}$/)), format: text,
  group: text, resource: id, resource_name: text, version: text, download_url: link
});
export const pack = S.Struct({
  id, name: text, version: text, category: text, description: text, icon: text, series: id,
  requires: S.mutable(S.Array(id)), tags: names, formats: names, size: count, file_count: count,
  url: link, download_url: link, files_url: link, match: S.optional(file)
});
export const page = <T>(item: S.Schema<T>) => S.Struct({
  revision: S.NonEmptyString, offset: count, total: count,
  limit: S.Int.check(S.isBetween({minimum: 1, maximum: 200})), items: S.mutable(S.Array(item)),
  facets: S.Struct({
    categories: S.optional(names), formats: names, groups: S.optional(names), tags: S.optional(names)
  })
});
const revision = S.Struct({id: S.NonEmptyString, published: text, packages: count});
export const status = S.Struct({
  state: S.Literals(["ready", "empty", "degraded"]), current: text, started: text,
  revisions: S.mutable(S.Array(revision)), objects: count, unavailable: count, bytes: count,
  disk: S.Struct({total: count, available: count, reserve: count}),
  active: count, limit: count, downloads: count, sent: count
});

export type FileEntry = typeof file.Type;
export type Pack = typeof pack.Type;
export type Page<T> = ReturnType<typeof page<T>>["Type"];
export type Revision = typeof revision.Type;
export type Status = typeof status.Type;

export interface Collection<A> {
  item: S.Schema<A>;
  belongsTo(value: A, revision: string): boolean;
}

const root = (id: string) => "/api/v1/resources/" + id;
const suffix = (revision: string) => "?revision=" + encodeURIComponent(revision);
export const files: Collection<FileEntry> = {
  item: file,
  belongsTo: (item, revision) => item.download_url.startsWith(root(item.resource) + "/files/") &&
    item.download_url.endsWith(suffix(revision))
};
export const packs: Collection<Pack> = {
  item: pack,
  belongsTo(item, revision) {
    const base = root(item.id), query = suffix(revision);
    return item.url === base + query && item.files_url === base + "/files" + query &&
      item.download_url === base + "/download" + query &&
      (!item.match || (item.match.resource === item.id && files.belongsTo(item.match, revision)));
  }
};
export interface Snapshot {
  revision: string;
  packs: Pack[];
  byId: Map<string, Pack>;
  bytes: number;
  files: number;
}
