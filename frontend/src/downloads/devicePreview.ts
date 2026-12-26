import * as Effect from 'effect/Effect';
import {fromPromise} from '../core/tasks';
import {DownloadService} from './library';
import {localDevicePreviews} from './local-thumbnails';
import {hosted} from './peer';

// An uninstalled full model must never be fetched just to render its card.
export const previewTask = Effect.fn('Downloads.card')(function*(url: string) {
  const library = yield* DownloadService;
  const asset = library.asset(url);
  if (hosted) {
    if (asset?.preview) return yield* library.readPreview(asset.preview);
  } else {
    const name = url.split(/[?#]/)[0].split('/').pop();
    const local = localDevicePreviews['./device-previews/' + name];
    if (local) {
      const data = yield* fromPromise(async signal => {
        const response = await fetch(local, {signal});
        return response.ok ? response.arrayBuffer() : undefined;
      });
      if (data) return data;
    }
  }
  if (asset && library.installed.has(asset.sha256)) return yield* library.readFile(asset);
  return undefined;
});
