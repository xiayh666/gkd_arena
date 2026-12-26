import * as Effect from 'effect/Effect';
import {attempt} from './tasks';

// Once the browser accepts the click its read outlives the initiating
// component. Only URL revocation detaches, never the transfer or the click.
export function browserDownload(blob: Blob, filename: string, grace = 1000) {
  return Effect.acquireUseRelease(
    attempt(() => URL.createObjectURL(blob)),
    href => attempt(() => {
      const link = document.createElement('a');
      link.href = href;
      link.download = filename;
      document.body.append(link);
      try { link.click(); } finally { link.remove(); }
      return filename;
    }),
    href => Effect.forkDetach(Effect.delay(Effect.sync(() => URL.revokeObjectURL(href)), grace)),
  );
}
