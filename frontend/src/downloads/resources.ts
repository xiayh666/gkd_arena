import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {contract} from '../core/contract';
import {attempt, fromPromise} from '../core/tasks';
import {ResourceLink} from './connection';
import {hosted} from './peer';

const simulation = contract(S.Struct({density:S.Finite, seed:S.Finite}), '推演参数格式无效');

// CAD uploads and simulations are writes. The resource protocol excludes
// them from link fallback, even when the peer disappears before its reply.
export const requestResource = Effect.fn('Resources.request')(function*(
  path: string, options: Omit<RequestInit, 'signal'> = {},
) {
  if (!hosted) return yield* fromPromise(signal => fetch(path, {...options, signal}));
  const link = yield* ResourceLink;
  const {body} = options;
  const parameters = typeof body === 'string'
    ? yield* Effect.flatMap(attempt((): unknown => JSON.parse(body)), simulation)
    : undefined;
  const data = yield* link.bytes(path, {
    upload: body instanceof File ? body : undefined,
    simulation: parameters,
  });
  return new Response(data);
});
