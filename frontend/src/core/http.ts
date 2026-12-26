import * as Context from 'effect/Context';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import {attempt, fromPromise} from './tasks';

// The only capability required by workspace operations. Tests provide
// an in-memory transport without a running gateway, robot or browser.
export class WorkspaceTransport extends Context.Service<WorkspaceTransport, {
  readonly send: (path: string, init: RequestInit) => Promise<Response>;
}>()('arena/WorkspaceTransport') {}

export class RequestError extends Data.TaggedError('RequestError')<{
  readonly status: number;
  readonly message: string;
  readonly code?: string;
}> {}

export class TransportError extends Data.TaggedError('TransportError')<{
  readonly kind: 'timeout' | 'transport' | 'encoding' | 'decoding';
  readonly message: string;
}> {}

export const isConflict = (error: unknown) => error instanceof RequestError && error.status === 409;

export function exchange(path: string, method = 'GET', payload?: {body: unknown}) {
  const response = Effect.gen(function*() {
    const transport = yield* WorkspaceTransport;
    const init: RequestInit = payload
      ? {method, headers: {'Content-Type': 'application/json'}, body: yield* attempt(() => JSON.stringify(payload.body)).pipe(
        Effect.mapError(() => new TransportError({kind: 'encoding', message: '请求内容无法序列化'})),
      )}
      : {method, cache: 'no-store'};
    // Keep the transport's signal live during decoding, including slow bodies.
    const {reply, data} = yield* fromPromise(async signal => {
      const reply = await transport.send('/api/v1/' + path, {...init, signal});
      const data: unknown = reply.status === 204 || reply.status === 205 ? undefined
        : reply.ok ? await reply.json() : await reply.json().catch(() => undefined);
      return {reply, data};
    }).pipe(Effect.mapError(error => error instanceof SyntaxError
      ? new TransportError({kind: 'decoding', message: '响应不是有效的 JSON'})
      : new TransportError({kind: 'transport', message: error.message})));
    if (reply.ok) return data;
    const detail = typeof data === 'object' && data !== null ? data : {};
    return yield* Effect.fail(new RequestError({
      status: reply.status,
      code: 'code' in detail && typeof detail.code === 'string' ? detail.code : undefined,
      message: 'message' in detail && typeof detail.message === 'string' && detail.message
        ? detail.message : '请求失败 (' + reply.status + ')',
    }));
  });
  // There is no automatic retry of a write, including on timeout.
  return Effect.timeoutOrElse(response, {
    duration: 10_000,
    orElse: () => Effect.fail(new TransportError({kind: 'timeout', message: '请求超时'})),
  });
}
