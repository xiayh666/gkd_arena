import * as Effect from 'effect/Effect';
import {fromPromise, run} from '../core/tasks';
import {hosted, peer} from './peer';

// Use the same authenticated transport for manifests, CAD uploads, models
// and experiment output. A hosted request cannot fall back to plain HTTP.
export function resourceTask(path: string, options: Omit<RequestInit, 'signal'> = {}) {
  if (!hosted) return fromPromise(signal => fetch(path, {...options, signal}));
  const {body} = options;
  return Effect.map(fromPromise(signal => peer.buffer(path, {
    signal,
    upload: body instanceof File ? body : undefined,
    simulation: typeof body === 'string' ? JSON.parse(body) : undefined,
  })), data => new Response(data));
}

export function resourceResponse(path: string, options: RequestInit = {}) {
  const {signal, ...rest} = options;
  return run(resourceTask(path, rest), signal ?? undefined);
}
