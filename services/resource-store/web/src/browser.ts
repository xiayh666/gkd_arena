import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { StoreVisibility } from "./application/catalog";
import { PreferenceStorage } from "./application/preferences";
import { Clipboard } from "./application/store";
import { nextRefresh } from "./repository";
import { StoreTransport } from "./transport";

// The HTTP fallback must remain inside the active modal's focus trap.
function copy(value: string, target: HTMLElement) {
  if (navigator.clipboard) return Effect.tryPromise(() => navigator.clipboard.writeText(value));
  return Effect.try(() => {
    const previous = document.activeElement;
    const text = document.createElement("textarea");
    try {
      text.value = value;
      text.style.position = "fixed";
      text.style.opacity = "0";
      (target.closest('[role="dialog"]') || document.body).append(text);
      text.select();
      if (!document.execCommand("copy")) throw Error("Clipboard unavailable");
    } finally {
      text.remove();
      if (previous instanceof HTMLElement) previous.focus({preventScroll: true});
    }
  });
}

export function browserPorts() {
  return Layer.mergeAll(
    Layer.succeed(StoreTransport, {get: (path, signal) => fetch(path, {signal, cache: "no-store"})}),
    Layer.succeed(StoreVisibility, {nextRefresh: nextRefresh(document)}),
    Layer.succeed(PreferenceStorage, {
      read: key => localStorage.getItem(key), write: (key, value) => localStorage.setItem(key, value)
    }),
    Layer.succeed(Clipboard, {write: copy})
  );
}
