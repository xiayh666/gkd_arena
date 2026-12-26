import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { catalogLayer, type Catalog, type StoreVisibility } from "./catalog";
import { preferencesLayer, type Notices, type Preferences, type PreferenceStorage } from "./preferences";
import type { StoreTransport } from "../transport";

export class Clipboard extends Context.Service<Clipboard, {
  write(value: string, target: HTMLElement): Effect.Effect<void, Error>;
}>()("store/Clipboard") {}

export type Ports = StoreTransport | StoreVisibility | PreferenceStorage | Clipboard;
export type Services = Catalog | Preferences | Notices | Clipboard;
export const storeLayer = (ports: Layer.Layer<Ports>) =>
  Layer.provideMerge(Layer.merge(catalogLayer, preferencesLayer), ports);

// All subscriptions run in the one runtime owned by the entry point.
// Disposing the host interrupts them before closing their shared services.
export function launchStore(ports: Layer.Layer<Ports>, defect: (error: unknown) => void) {
  const runtime = ManagedRuntime.make(storeLayer(ports));
  function observe<A, E>(task: Effect.Effect<A, E, Services>, failure = defect) {
    const fiber = runtime.runFork(task);
    const remove = fiber.addObserver(exit => {
      if (exit._tag === "Failure" && !Cause.hasInterruptsOnly(exit.cause)) failure(Cause.squash(exit.cause));
    });
    return () => { remove(); fiber.interruptUnsafe(); };
  }
  const dispatch = (command: Effect.Effect<void, never, Services>) => { observe(command); };
  return {observe, dispatch, dispose: runtime.dispose};
}
export type Store = ReturnType<typeof launchStore>;
