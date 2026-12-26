import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { FileEntry } from "../contracts";
import { previewBytes } from "../repository";
import { StoreError } from "../transport";

export interface PreviewTarget<Model> {
  readonly open: Effect.Effect<{
    attach(model: Model): void;
    reset(): void;
  }, StoreError, Scope.Scope>;
  decode(bytes: ArrayBuffer, format: string): Promise<Model>;
  release(model: Model): void;
}

const invalidModel = () => new StoreError({reason: "model", message: "无法预览此模型"});

// A decoder may be unable to abort. Close the canvas immediately and dispose
// its outstanding result on arrival without attaching to a newer selection.
export const preview = Effect.fn("Store.preview")(function*<A>(file: FileEntry, target: PreviewTarget<A>) {
  const surface = yield* target.open;
  const bytes = yield* previewBytes(file);
  let retired = false;
  let release: (() => void) | undefined;
  yield* Effect.addFinalizer(() => Effect.sync(() => { retired = true; release?.(); }));
  const model = yield* Effect.tryPromise({
    try: async () => {
      const value = await target.decode(bytes, file.format);
      if (retired) target.release(value);
      else release = () => target.release(value);
      return value;
    },
    catch: invalidModel
  });
  yield* Effect.try({try: () => surface.attach(model), catch: invalidModel});
  return {reset: () => { if (!retired) surface.reset(); }};
});
