import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Collection, FileEntry } from "../contracts";
import { loadLibrary, loadPage, tryRequest, type Library } from "../repository";
import { deadline, StoreTransport } from "../transport";
import { preview, type PreviewTarget } from "./preview";
import { openQuery } from "./query";

export class StoreVisibility extends Context.Service<StoreVisibility, {
  readonly nextRefresh: Effect.Effect<void>;
}>()("store/Visibility") {}

const makeCatalog = Effect.gen(function*() {
  const visibility = yield* StoreVisibility;
  const transport = yield* StoreTransport;
  const provide = Effect.provideService(StoreTransport, transport);
  return {
    library: (requested: string) => provide(openQuery(
      (previous?: Library) => deadline(loadLibrary(requested, previous?.snapshot)),
      {retain: true, next: visibility.nextRefresh}
    )),
    page: <A>(source: Collection<A>, path: string, delay: number, all: boolean) =>
      provide(openQuery(() => deadline(loadPage(source, path, all)), {delay})),
    request: (path: string) => provide(openQuery(() => tryRequest(path), {manual: true})),
    preview: <A>(file: FileEntry, target: PreviewTarget<A>) => provide(openQuery(() => preview(file, target)))
  };
});
export class Catalog extends Context.Service<Catalog, Effect.Success<typeof makeCatalog>>()("store/Catalog") {}
export const catalogLayer = Layer.effect(Catalog, makeCatalog);
