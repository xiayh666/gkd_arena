import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";

// The store is also built as an independent Go binary. Keep its read-only
// capability independent of the Arena workspace, session and peer transport.
export class StoreTransport extends Context.Service<StoreTransport, {
  readonly get: (path: string, signal: AbortSignal) => Promise<Response>;
}>()("store/Transport") {}

export class StoreError extends Data.TaggedError("StoreError")<{
  readonly reason: "http" | "format" | "revision" | "size";
  readonly message: string;
  readonly status?: number;
}> {}

const browser = {
  get: (path: string, signal: AbortSignal) => fetch(path, {signal, cache: "no-store"})
};

export const io = <A>(read: (signal: AbortSignal) => PromiseLike<A>) =>
  Effect.tryPromise({try: read, catch: reason => reason instanceof Error ? reason : Error(String(reason))});

export function read<A>(path: string, decode: (reply: Response) => Promise<A>) {
  return Effect.flatMap(StoreTransport, transport =>
    io(async signal => decode(await transport.get(path, signal))));
}

export function checked<A>(path: string, decode: (reply: Response) => Promise<A>) {
  return read(path, async reply => {
    if (!reply.ok) throw new StoreError({reason: "http", message: "HTTP " + reply.status, status: reply.status});
    return decode(reply);
  });
}

export function json<A>(path: string, schema: S.Schema<A>) {
  const accepts = S.is(schema);
  return checked<unknown>(path, reply => reply.json().catch(() => undefined)).pipe(
    Effect.filterOrFail(accepts, () => new StoreError({reason: "format", message: "资源服务响应格式无效"}))
  );
}

export function observe<A, E>(task: Effect.Effect<A, E, StoreTransport>, success: (data: A) => void, failure: () => void) {
  return Effect.runCallback(Effect.provideService(task, StoreTransport, browser), {
    onExit(exit) {
      if (exit._tag === "Success") success(exit.value);
      else if (!Cause.hasInterruptsOnly(exit.cause)) failure();
    }
  });
}
