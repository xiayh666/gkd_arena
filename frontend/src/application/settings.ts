import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {Notices} from '../core/notices';
import {StorageAccess} from '../core/storage';
import {attempt} from '../core/tasks';
import {logLevels, type LogLevel} from '../simulation/console';

const logKey = 'arena.console.log-level.v1';
const makeSettings = Effect.gen(function*() {
  const storage = yield* StorageAccess;
  const notices = yield* Notices;
  const stored = yield* attempt(() => storage.device().getItem(logKey)).pipe(Effect.catch(() => Effect.succeed(null)));
  const level = yield* SubscriptionRef.make<LogLevel>(logLevels.find(value => value === stored) ?? 'info');

  // Even a restricted browser can remember the selection within this workspace.
  const setLogLevel = (value:LogLevel) => Effect.gen(function*() {
    if (value === SubscriptionRef.getUnsafe(level)) return;
    yield* SubscriptionRef.set(level, value);
    yield* attempt(() => storage.device().setItem(logKey, value)).pipe(
      Effect.catch(() => notices.post('浏览器无法保存日志级别，本次打开期间仍然有效。', 'warning')),
    );
  });
  return {setLogLevel, logLevel:() => SubscriptionRef.getUnsafe(level), changes:SubscriptionRef.changes(level)};
});

export class WorkspaceSettings extends Context.Service<WorkspaceSettings,
  Effect.Success<typeof makeSettings>>()('arena/WorkspaceSettings') {}
export const settingsLayer = Layer.effect(WorkspaceSettings, makeSettings);
