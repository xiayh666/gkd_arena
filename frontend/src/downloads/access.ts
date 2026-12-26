import * as Effect from 'effect/Effect';
import {canDownload, type Member} from '../accounts/identity';
import {listen, subscribe} from '../core/lifetime';
import {attempt, fromPromise} from '../core/tasks';
import {cancelIndex, loadIndex} from './browserIndex';
import {downloads} from './library';
import {peer} from './peer';

export const openLibrary = Effect.fn('Downloads.openLibrary')(function*(user: Member, index?: string) {
  if (!canDownload(user)) return;
  if (!index) return yield* Effect.fail(Error('资源清单暂不可用，请刷新页面'));
  const packs = yield* fromPromise(() => loadIndex(user.id, index));
  yield* attempt(() => downloads.accept(user.id, index, packs));
  if (!downloads.enabled) {
    // Installation state must also be available to the first download gate.
    yield* fromPromise(() => downloads.start(true, user.owner ? undefined : user.id));
  } else if (downloads.checking) {
    yield* fromPromise(() => downloads.refresh());
  }
});

export const watchRecovery = (resume: () => void) => Effect.gen(function*() {
  yield* subscribe(() => peer.subscribe(() => {
    if (peer.snapshot() === 'connected') resume();
  }));
  yield* listen(window, 'online', resume);
});

export function restartIndex() {
  cancelIndex();
  if (peer.snapshot() === 'connecting') peer.close();
}
