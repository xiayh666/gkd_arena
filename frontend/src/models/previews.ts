import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';

export interface Preview {
  readonly image: string;
  readonly model: string;
  readonly crop: {x: number; y: number; size: number};
  readonly width: number;
  readonly height: number;
}

// A route transition must read the same frame synchronously as the card.
// Only the current workspace can retain these images of private models.
const make = Effect.gen(function*() {
  const frames = new Map<string, Preview>();
  const listeners = new Map<string, Set<() => void>>();
  let active = true;
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    active = false;
    frames.clear();
    listeners.clear();
  }));
  return {
    get: (key: string) => frames.get(key),
    publish(key: string, frame: Preview) {
      if (!active) return;
      frames.set(key, frame);
      listeners.get(key)?.forEach(listener => listener());
    },
    subscribe(key: string, listener: () => void) {
      if (!active) return () => {};
      const subscribers = listeners.get(key) ?? new Set();
      listeners.set(key, subscribers);
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
        if (!subscribers.size && listeners.get(key) === subscribers) listeners.delete(key);
      };
    },
  };
});

export class PreviewFrames extends Context.Service<PreviewFrames, Effect.Success<typeof make>>()('arena/PreviewFrames') {}
export const previewLayer = Layer.effect(PreviewFrames, make);
