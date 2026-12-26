import * as Effect from 'effect/Effect';
import {asError} from './tasks';

/** A request may succeed and still be rolled back by quota enforcement.
 * Publish the result only after the entire transaction has committed. */
export function transaction<T>(
  db: IDBDatabase, table: string, mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T> | undefined,
  onAbort: (error: DOMException | null) => Error,
) {
  return Effect.callback<T, Error>(resume => {
    let tx: IDBTransaction | undefined;
    try {
      const active = tx = db.transaction(table, mode);
      const request = action(active.objectStore(table));
      active.oncomplete = () => resume(Effect.succeed(request?.result as T));
      active.onabort = () => resume(Effect.fail(onAbort(active.error)));
    } catch (error) {
      try { tx?.abort(); } catch { /* Already inactive. */ }
      resume(Effect.fail(asError(error)));
    }
    return Effect.sync(() => {
      try { tx?.abort(); } catch { /* Already committed. */ }
    });
  });
}
