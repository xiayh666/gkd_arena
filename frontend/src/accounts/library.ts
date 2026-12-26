import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {contract, list} from '../core/contract';
import {fromPromise} from '../core/tasks';
import {peer} from '../downloads/peer';

const path = S.String.check(S.isStartingWith('/api/v1/resources/'));
const text = S.String;
const count = S.Int.check(S.isGreaterThanOrEqualTo(0));
const pack = S.Struct({
  id: S.NonEmptyString, series: text, name: text, version: text, category: text, description: text,
  size: count, file_count: count, icon: text, files_url: path, download_url: path,
});
const asset = S.Struct({
  name: text, filename: text, group: text, format: text, size: count, sha256: text, download_url: path,
});
export type Pack = typeof pack.Type;
const names = S.optional(list(text));
const facets = S.Struct({categories: names, groups: names, formats: names});

export function libraryPath(path: string) {
  if (!path.startsWith('/api/v1/resources/')) throw Error('资源地址无效');
  return path.replace('/api/v1/', '/api/library/');
}

function catalog<A>(schema: S.Schema<A>) {
  const read = contract(S.Struct({items: list(schema), total: count, revision: S.NonEmptyString, facets}),
    '资源目录格式不正确');
  return (url: string) => Effect.gen(function*() {
    const query = new URLSearchParams(url.split('?')[1]);
    if (query.get('q')) yield* Effect.sleep(240);
    const result = yield* fromPromise(signal => peer.json<unknown>(url, {signal}));
    const page = yield* read(result);
    const expected = query.get('revision');
    if (expected && page.revision !== expected) return yield* Effect.fail(Error('资源版本已更新，请重新打开资源包。'));
    return page;
  });
}
export const packs = catalog(pack);
export const assets = catalog(asset);
