import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

export class PreferenceStorage extends Context.Service<PreferenceStorage, {
  read(key: string): string | null;
  write(key: string, value: string): void;
}>()("store/PreferenceStorage") {}

const preset = Schema.Struct({
  name: Schema.NonEmptyString, query: Schema.String, category: Schema.String,
  formats: Schema.mutable(Schema.Array(Schema.String)), tags: Schema.mutable(Schema.Array(Schema.String)),
  files: Schema.Boolean
});
export type Preset = typeof preset.Type;
export type FilterSpec = Omit<Preset, "name">;
export type Severity = "info" | "success" | "warning" | "error";
type Notice = {readonly id: number; readonly message: string; readonly severity: Severity};

const makeNotices = Effect.gen(function*() {
  const state = yield* SubscriptionRef.make<readonly Notice[]>([]);
  let next = 0;
  const post = (message: string, severity: Severity = "info") => SubscriptionRef.update(state, queue =>
    queue.some(item => item.message === message) ? queue : [...queue, {id: ++next, message, severity}].slice(-8));
  const dismiss = (id: number) => SubscriptionRef.update(state, queue => queue[0]?.id === id ? queue.slice(1) : queue);
  return {changes: SubscriptionRef.changes(state), snapshot: SubscriptionRef.get(state), post, dismiss};
});
export class Notices extends Context.Service<Notices, Effect.Success<typeof makeNotices>>()("store/Notices") {}

const favoritesKey = "resource-store:favorites";
const filtersKey = "resource-store:saved-filters";

const makePreferences = Effect.gen(function*() {
  const storage = yield* PreferenceStorage;
  const notices = yield* Notices;
  function read<A>(key: string, schema: Schema.Schema<A>): A[] {
    try {
      const list: unknown = JSON.parse(storage.read(key) ?? "[]");
      return Array.isArray(list) ? list.filter(Schema.is(schema)) : [];
    } catch { return []; }
  }
  const state = yield* SubscriptionRef.make({
    favorites: [...new Set(read(favoritesKey, Schema.String))],
    presets: read(filtersKey, preset)
  });
  // Storage can be denied on a LAN origin. Keep the in-memory preferences
  // for the lifetime of this application and only confirm durable writes.
  const persist = (key: string, values: unknown[], warning: string, success?: string) => Effect.matchEffect(
    Effect.try(() => storage.write(key, JSON.stringify(values))), {
      onSuccess: () => success ? notices.post(success, "success") : Effect.void,
      onFailure: () => notices.post(warning, "warning")
    });
  const toggle = (series: string) => SubscriptionRef.updateEffect(state, current => {
    const favorites = current.favorites.includes(series)
      ? current.favorites.filter(id => id !== series) : [...current.favorites, series];
    return Effect.as(persist(favoritesKey, favorites, "此浏览器仅在本次访问中保留收藏"), {...current, favorites});
  });
  const save = (name: string, filters: FilterSpec) => SubscriptionRef.updateEffect(state, current => {
    const label = name.trim();
    if (!label || current.presets.some(p => p.name === label)) return Effect.succeed(current);
    const presets = [...current.presets, {...filters, name: label}];
    return Effect.as(persist(filtersKey, presets, "当前浏览器仅在本次访问中保留筛选", "已保存到此浏览器"),
      {...current, presets});
  });
  const remove = (name: string) => SubscriptionRef.updateEffect(state, current => {
    const presets = current.presets.filter(p => p.name !== name);
    return Effect.as(persist(filtersKey, presets, "当前浏览器仅在本次访问中保留筛选"), {...current, presets});
  });
  return {changes: SubscriptionRef.changes(state), snapshot: SubscriptionRef.get(state), toggle, save, remove};
});
export class Preferences extends Context.Service<Preferences, Effect.Success<typeof makePreferences>>()("store/Preferences") {}
export const preferencesLayer = Layer.provideMerge(
  Layer.effect(Preferences, makePreferences), Layer.effect(Notices, makeNotices)
);
