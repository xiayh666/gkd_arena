import * as Effect from 'effect/Effect';
import {canDownload, type Member} from '../accounts/identity';
import {listen, subscribe} from '../core/lifetime';
import {attempt} from '../core/tasks';
import {BrowserIndex} from './browserIndex';
import {DownloadService} from './library';
import {ResourceLink} from './connection';

export const openLibrary = Effect.fn('Downloads.openLibrary')(function*(user: Member, index?: string) {
  if (!canDownload(user)) return;
  if (!index) return yield* Effect.fail(Error('资源清单暂不可用，请刷新页面'));
  const manifest = yield* BrowserIndex;
  const library = yield* DownloadService;
  const packs = yield* manifest.read(user.id, index);
  yield* attempt(() => library.accept(user.id, index, packs));
  if (!library.enabled) {
    // Installation state must also be available to the first download gate.
    yield* library.initialize(true, user.owner ? undefined : user.id);
  } else if (library.checking) {
    yield* library.scan;
  }
});

export const watchRecovery = (resume: () => void) => Effect.gen(function*() {
  const link = yield* ResourceLink;
  yield* subscribe(() => link.subscribe(() => {
    if (link.snapshot() === 'connected') resume();
  }));
  yield* listen(window, 'online', resume);
});

export const restartIndex = Effect.gen(function*() {
  const index = yield* BrowserIndex;
  const link = yield* ResourceLink;
  index.cancel();
  if (link.snapshot() === 'connecting') link.close();
});
