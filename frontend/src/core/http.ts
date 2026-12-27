import * as Context from 'effect/Context';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import {attempt, fromPromise} from './tasks';

export type PreparedRequest = (signal: AbortSignal) => Promise<Response>;

// The only capability required by workspace operations. Tests provide
// an in-memory transport without a running gateway, robot or browser.
export class WorkspaceTransport extends Context.Service<WorkspaceTransport, {
  send(path: string, init?: RequestInit): Promise<Response>;
  // A remote transport can validate and open its channel before the request
  // clock starts. Preparation must never submit the command.
  prepare?(path: string, init: RequestInit): Promise<PreparedRequest>;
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

const transportFailure = (error: Error) => new TransportError({kind:'transport', message:error.message});

export function exchange(path: string, method = 'GET', payload?: {body: unknown}) {
  return Effect.gen(function*() {
    const transport = yield* WorkspaceTransport;
    const init: RequestInit = payload
      ? {method, headers: {'Content-Type': 'application/json'}, body: yield* attempt(() => JSON.stringify(payload.body)).pipe(
        Effect.mapError(() => new TransportError({kind: 'encoding', message: '请求内容无法序列化'})),
      )}
      : {method, cache: 'no-store'};
    const url = '/api/v1/' + path;
    const send: PreparedRequest = transport.prepare
      ? yield* fromPromise(signal => transport.prepare!(url, {...init, signal})).pipe(Effect.mapError(transportFailure))
      : signal => transport.send(url, {...init, signal});
    // One submission and one deadline, including slow response bodies.
    const {reply, data} = yield* fromPromise(async signal => {
      const reply = await send(signal);
      const data: unknown = reply.status === 204 || reply.status === 205 ? undefined
        : reply.ok ? await reply.json() : await reply.json().catch(() => undefined);
      return {reply, data};
    }).pipe(
      Effect.mapError(error => error instanceof SyntaxError
        ? new TransportError({kind: 'decoding', message: '响应不是有效的 JSON'}) : transportFailure(error)),
      Effect.timeoutOrElse({
        duration: 10_000,
        orElse: () => Effect.fail(new TransportError({kind:'timeout', message:'请求超时'})),
      }),
    );
    if (reply.ok) return data;
    const detail = typeof data === 'object' && data !== null ? data : {};
    return yield* Effect.fail(new RequestError({
      status: reply.status,
      code: 'code' in detail && typeof detail.code === 'string' ? detail.code : undefined,
      message: 'message' in detail && typeof detail.message === 'string' && detail.message
        ? detail.message : '请求失败 (' + reply.status + ')',
    }));
  });
}
