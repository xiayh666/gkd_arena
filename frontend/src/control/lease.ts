import * as Effect from 'effect/Effect';
import {fromPromise} from '../core/tasks';

type LeaseRequest = {action:'claim'} | {action:'release'; lease:string};
type Send = (body: LeaseRequest) => Promise<{lease?:string}>;

/** Admission is cancelable. Once the claim is sent, wait for its bounded
 * response so a late lease can still be released. Never retry or rearm. */
export function remoteLease(send: Send, beforeClaim?: () => Promise<void>) {
  return Effect.gen(function*() {
    if (beforeClaim) yield* fromPromise(beforeClaim);
    const claim = Effect.flatMap(fromPromise(() => send({action:'claim'})), reply =>
      reply.lease ? Effect.succeed(reply.lease) : Effect.fail(Error('未获得操控租约')),
    );
    return yield* Effect.acquireRelease(claim, lease =>
      Effect.ignore(fromPromise(() => send({action:'release', lease}))),
    );
  });
}
