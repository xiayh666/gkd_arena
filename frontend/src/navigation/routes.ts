import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {list} from '../core/contract';
import {attempt} from '../core/tasks';
import {StorageAccess} from '../core/storage';
import type {NavigationSnapshot} from './navigation-view';

const coordinate = S.Finite.check(S.isGreaterThan(-1e6), S.isLessThan(1e6));
const points = list(S.mutable(S.Tuple([coordinate, coordinate]))).check(S.isMaxLength(256));
const route = points.check(S.isMinLength(2));
export const validPoints = S.is(route);
const entry = S.Struct({
  id: S.NonEmptyString, name: S.NonEmptyString, points: route,
  generation: S.optional(S.NullOr(list(S.Finite))),
  sourceEpoch: S.optional(S.NullOr(S.Finite)), resets: S.optional(S.NullOr(S.Finite)),
});
export type Entry = typeof entry.Type;
export type Point = typeof points.Type[number];

export class RouteIssue extends Data.TaggedError('RouteIssue')<{message: string}> {}

function read<A>(key: string, decode: (raw: unknown) => A, empty: A) {
  return Effect.flatMap(StorageAccess, storage =>
    attempt(() => decode(JSON.parse(storage.device().getItem(key) || '[]')))).pipe(
    Effect.catch(() => Effect.succeed(empty)),
  );
}

const isPath = S.is(points), isEntry = S.is(entry);
export const currentRoute = (key: string) => read<Point[]>(key, raw => isPath(raw) ? raw : [], []);
export const savedRoutes = (key: string) => read<Entry[]>(key, raw => Array.isArray(raw) ? raw.filter(isEntry) : [], []);
export const writeRoutes = (key: string, value: Entry[] | Point[]) =>
  Effect.flatMap(StorageAccess, storage => attempt(() => storage.device().setItem(key, JSON.stringify(value))));

export function addRoute(key: string, existing: Entry[], name: string, line: Point[], snapshot: NavigationSnapshot | null) {
  return Effect.gen(function*() {
    const label = name.trim();
    if (!label || !validPoints(line)) return yield* Effect.fail(new RouteIssue({message:'请输入路线名称并检查路线点。'}));
    if (existing.some(e => e.name === label)) return yield* Effect.fail(new RouteIssue({message:'路线名称已存在，请使用其他名称'}));
    const id = yield* attempt(() => crypto.randomUUID());
    const added = {
      id, name:label, points:line, generation:snapshot?.generation ?? null,
      sourceEpoch:snapshot?.source_epoch ?? null, resets:snapshot?.resets ?? null,
    };
    const entries = [...existing, added];
    yield* writeRoutes(key, entries);
    return {id, entries};
  });
}
