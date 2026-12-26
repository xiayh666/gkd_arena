import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import {attempt, fromPromise, withDeadline} from './tasks';

// The only capability required by workspace operations. A test can supply
// an in-memory transport without a running gateway, robot or browser.
export class WorkspaceTransport extends Context.Service<WorkspaceTransport, {
  readonly send: (path: string, init: RequestInit) => Promise<Response>;
}>()('arena/WorkspaceTransport') {}

export class RequestError extends Error {
  readonly _tag = 'RequestError';
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function exchange<T>(path: string, method = 'GET', payload?: {body: unknown}) {
  const response = Effect.gen(function*() {
    const transport = yield* WorkspaceTransport;
    const init: RequestInit = payload
      ? {method, headers: {'Content-Type': 'application/json'}, body: yield* attempt(() => JSON.stringify(payload.body))}
      : {method, cache: 'no-store'};
    // Keep the transport's signal live during decoding, including slow bodies.
    const {reply, data} = yield* fromPromise(async signal => {
      const reply = await transport.send('/api/v1/' + path, {...init, signal});
      const data = reply.status === 204 || reply.status === 205 ? undefined
        : reply.ok ? await reply.json() : await reply.json().catch(() => undefined);
      return {reply, data};
    });
    if (!reply.ok) return yield* Effect.fail(
      new RequestError(reply.status, data?.message || '请求失败 (' + reply.status + ')'),
    );
    return data as T;
  });
  // There is no automatic retry of a write, including on timeout.
  return withDeadline(response, 10_000);
}
