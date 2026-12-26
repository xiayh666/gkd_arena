import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {contract, InvalidResponse, list} from '../core/contract';
import {ResourceLink} from '../downloads/connection';

const path = S.String.check(S.isStartingWith('/api/v1/resources/'));
const text = S.String;
const count = S.Int.check(S.isGreaterThanOrEqualTo(0));
const pack = S.Struct({
  id: text.check(S.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/)),
  series: text, name: text, version: text, category: text, description: text,
  size: count, file_count: count, icon: text, files_url: path, download_url: path,
});
const asset = S.Struct({
  name: text, filename: S.NonEmptyString, group: text, format: text, size: count,
  sha256: S.NonEmptyString, download_url: path,
});
export type Pack = typeof pack.Type;
const names = S.optional(list(text));
const facets = S.Struct({categories: names, groups: names, formats: names});

export function libraryPath(path: string) {
  if (!path.startsWith('/api/v1/resources/')) throw Error('资源地址无效');
  return path.replace('/api/v1/', '/api/library/');
}

type Membership<A> = (item: A, revision: string, path: string) => boolean;

// Links are capabilities for a specific package and revision. Validate
// before rendering a button or issuing a second read through the peer.
function catalog<A>(schema: S.Schema<A>, belongsTo: Membership<A>) {
  const read = contract(S.Struct({
    items: list(schema), total: count, revision: text, facets,
    offset: S.optional(count), limit: S.optional(count),
  }), '资源目录格式不正确');
  return Effect.fn('Resources.catalog')(function*(url: string) {
    const link = yield* ResourceLink;
    const [path, search] = url.split('?');
    const query = new URLSearchParams(search);
    if (query.get('q')) yield* Effect.sleep(240);
    const page = yield* read(yield* link.json(url));
    const expected = query.get('revision');
    const start = Number(query.get('offset') || '0');
    const limit = Number(query.get('limit') || '50');
    const count = page.items.length;
    if ((expected && page.revision !== expected) || (page.total && !page.revision) ||
        (page.offset !== undefined && page.offset !== start) ||
        (page.limit !== undefined && page.limit !== limit) ||
        count !== Math.max(0, Math.min(page.total - start, limit)) ||
        !page.items.every(item => belongsTo(item, page.revision, path)))
      return yield* Effect.fail(new InvalidResponse({message:'资源版本已更新，请重新打开资源包。'}));
    return page;
  });
}

export const packs = catalog<Pack>(pack, (item, revision) => {
  const root = '/api/v1/resources/' + item.id;
  const pin = '?revision=' + encodeURIComponent(revision);
  return item.files_url === root + '/files' + pin && item.download_url === root + '/download' + pin;
});

export const assets = catalog<typeof asset.Type>(asset, (item, revision, path) => {
  const root = path.replace('/api/library/', '/api/v1/') + '/';
  const [download, query] = item.download_url.split('?');
  if (!download.startsWith(root) || query !== 'revision=' + encodeURIComponent(revision)) return false;
  const filename = download.slice(root.length);
  try {
    return !filename.includes('/') && !item.filename.includes('/') && decodeURIComponent(filename) === item.filename;
  } catch {
    return false;
  }
});
