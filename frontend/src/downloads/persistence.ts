import * as Effect from 'effect/Effect';
import {fromPromise} from '../core/tasks';
import {DownloadService} from './library';

// Checking status never requests a grant or consumes the first-download offer.
// Quota and persistence are separate capabilities in several browsers.
export const inspectStorage = Effect.gen(function*() {
  const library = yield* DownloadService;
  const storage = library.persistence;
  const canRequest = typeof storage?.persist === 'function';
  const read = storage?.persisted
    ? library.persisted.pipe(Effect.catch(() => Effect.succeed(undefined)))
    : Effect.succeed(undefined);
  const estimate = fromPromise(() => storage?.estimate?.() ?? Promise.resolve<StorageEstimate>({})).pipe(
    Effect.catch(() => Effect.succeed<StorageEstimate>({})),
  );
  const [granted, {usage, quota}] = yield* Effect.all([read, estimate], {concurrency:'unbounded'});
  const supported = canRequest || typeof storage?.persisted === 'function';
  const status = !supported ? 'unsupported' : granted === true ? 'granted' : granted === false ? 'ordinary' : 'unknown';
  return {status, canRequest,
    usage:usage !== undefined && Number.isFinite(usage) && usage >= 0 ? usage : undefined,
    quota:quota !== undefined && Number.isFinite(quota) && quota > 0 ? quota : undefined,
  } as const;
});
