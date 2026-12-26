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
  readonly reason: "http" | "format" | "revision" | "size" | "network" | "timeout" | "unsupported" | "model";
  readonly message: string;
  readonly status?: number;
}> {}

export const deadline = <A, R>(task: Effect.Effect<A, StoreError, R>) =>
  Effect.timeoutOrElse(task, {
    duration: 15_000, orElse: () => Effect.fail(new StoreError({reason: "timeout", message: "资源服务响应超时"}))
  });

export function read<A>(path: string, decode: (reply: Response) => Promise<A>) {
  return Effect.flatMap(StoreTransport, transport => Effect.tryPromise({
    try: async signal => {
      const reply = await transport.get(path, signal);
      signal.throwIfAborted();
      return decode(reply);
    },
    catch: cause => cause instanceof StoreError ? cause :
      new StoreError({reason: "network", message: "无法读取资源服务响应"})
  }));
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
