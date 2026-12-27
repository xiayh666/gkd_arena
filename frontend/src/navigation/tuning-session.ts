import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import {latestWrites} from '../core/latestWrites';
import {missionIdentity, type MissionClient, type MissionReceipt, type StopReceipt} from './mission';
import {activeNavigationStates, mppiDefaults, parseTuning, tuningDraft, tuningForScale,
  type MppiConfig, type MppiDraft, type MppiKey} from './navigation-tuning';
import type {NavigationResult} from './navigation-view';

type Phase = '下次导航使用' | '已生效' | '编辑中' | '参数有误' | '保存失败' | '应用中' | '运行参数已更新' | '等待规划器确认' | '应用失败';
export interface TuningState {draft: MppiDraft; state: Phase; busy: boolean; scale:number}
export const initialTuning: TuningState = {draft: tuningDraft(mppiDefaults), scale:1, state: '下次导航使用', busy: false};
interface Options {
  submit: MissionClient;
  read(scale: number): string | null;
  save(value: string, scale: number): void;
  publish(state: TuningState): void;
  error(message: string): void;
}
const same = (a: MppiConfig, b: MppiConfig) =>
  Object.keys(mppiDefaults).every(key => a[key as MppiKey] === b[key as MppiKey]);

function load(options: Options, scale:number) {
  try {
    const local = JSON.parse(options.read(scale) || 'null');
    if (!local) return;
    const parsed = parseTuning(tuningDraft({...mppiDefaults, ...local}));
    if (!Object.keys(parsed.errors).length) return parsed.config;
  } catch { /* Storage is optional. */ }
}

export const openTuning = Effect.fn('Navigation.openTuning')(function*(options: Options) {
  const delay = yield* FiberHandle.makeRuntime<never>();
  let scale = 1;
  let stored = load(options, scale);
  let draft = tuningDraft(stored ?? mppiDefaults);
  const current = () => parseTuning(draft, scale);
  let phase: Phase = '下次导航使用';
  // A draft stays visible after a conflict. Each edit authorizes one commit,
  // shared by the debounce and blur handlers, only for its original mission.
  let edited = false, pending = false, busy = false;
  let retired = yield* Deferred.make<void>();
  let sample: NavigationResult | null = null, token = '';
  let revision: MissionReceipt | undefined;
  let suspended = false;
  let submitted: {draft: MppiDraft; token: string} | undefined;
  let superseded: string | undefined;
  let accepted: (MissionReceipt & {config: MppiConfig}) | undefined;
  const publish = (state: Phase) => {
    phase = state;
    options.publish({draft, state, busy, scale});
  };
  const save = (config: MppiConfig) => {
    try {
      options.save(JSON.stringify(config), scale);
      stored = config;
      return true;
    } catch {
      publish('保存失败');
      options.error('浏览器无法保存导航参数');
      return false;
    }
  };
  const apply = yield* latestWrites(
    ({config, owner}: {config: MppiConfig; owner: Deferred.Deferred<void>}) => Effect.gen(function*() {
      const plan = sample?.available ? sample.snapshot?.planning : null;
      if (owner !== retired || !plan?.mission_id || !activeNavigationStates.has(plan.state)) return;
      // A queued undo can match the old snapshot while the intervening write
      // has already advanced the planner's revision.
      if (accepted && accepted.id === plan.mission_id && (plan.config_revision ?? 0) < accepted.config_revision) {
        if (same(accepted.config, config)) return publish('等待规划器确认');
      } else if (plan.config && same(plan.config, config)) return publish('已生效');
      busy = true;
      publish('应用中');
      const request = options.submit(sample, {
        enabled:true, route:plan.route, config, expected_mission_id:plan.mission_id,
        expected_config_revision: revision?.id === plan.mission_id
          ? revision.config_revision : plan.config_revision ?? 0,
      });
      const result = yield* Effect.raceFirst(request, Deferred.await(owner));
      if (!result || !('id' in result) || owner !== retired) return;
      revision = result;
      accepted = {...result, config};
      busy = false;
      const echo = sample?.snapshot?.planning;
      if (!same(config, current().config)) return publish('编辑中');
      publish(echo?.config && echo.config_revision === result.config_revision && same(echo.config, config)
        ? '已生效' : '等待规划器确认');
    }),
    (error, request) => {
      if (request.owner !== retired) return;
      busy = false;
      pending = false;
      delay(Effect.void);
      publish('应用失败');
      options.error(error.message || '参数更新失败');
    },
  );

  function retireWrites() {
    const previous = retired;
    retired = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(previous, Effect.void);
    delay(Effect.void);
    pending = busy = false;
    revision = accepted = undefined;
  }
  function observe(value: NavigationResult | null) {
    // A transient feedback gap keeps the current draft. A different physical
    // scale owns its own recommendations, edits and pending commits.
    if (value && (value.robot_scale ?? 1) !== scale) {
      scale = value.robot_scale ?? 1;
      stored = load(options, scale);
      draft = tuningDraft(tuningForScale(scale, stored));
      edited = false;
    }
    sample = value;
    const plan = value?.available ? value.snapshot?.planning : null;
    const next = missionIdentity(value) + ':' + (plan?.mission_id ?? '');
    if (superseded === next && plan?.mission_id && activeNavigationStates.has(plan.state)) {
      sample = null;
      return;
    }
    superseded = undefined;
    if (token !== next) {
      token = next;
      retireWrites();
      publish(edited ? '编辑中' : '下次导航使用');
    }
    if (plan?.mission_id && (!edited || revision?.id !== plan.mission_id))
      revision = {id:plan.mission_id, config_revision:plan.config_revision ?? 0};
    if (suspended || !plan?.config) return;
    const profile = plan.config;
    if (edited) {
      const equal = same(profile, current().config);
      if (phase === '等待规划器确认' && revision && plan.mission_id === revision.id &&
          plan.config_revision === revision.config_revision && equal) publish('已生效');
      else if (phase === '已生效' && !equal) publish('运行参数已更新');
      return;
    }
    if (!activeNavigationStates.has(plan.state)) {
      if (!stored || plan.sampling === 'sac_mecanum_pretrained') {
        const {max_speed, acceleration, radius, tolerance} = profile;
        const recommendation = plan.sampling === 'mppi_database_profile' ? {...mppiDefaults, ...profile}
          : {...current().config, max_speed, acceleration, radius, tolerance};
        draft = tuningDraft(tuningForScale(scale, recommendation));
      }
      publish('下次导航使用');
    } else if (stored && !same(profile, stored)) publish('运行参数已更新');
    else {
      draft = tuningDraft({...mppiDefaults, ...profile});
      publish('已生效');
    }
  }
  function commit() {
    delay(Effect.void);
    if (!pending) return;
    pending = false;
    const {config, errors} = current();
    if (Object.keys(errors).length) return publish('参数有误');
    if (!save(config)) return;
    const plan = sample?.available ? sample.snapshot?.planning : null;
    if (suspended || !plan?.mission_id || !activeNavigationStates.has(plan.state))
      return publish('下次导航使用');
    apply({config, owner:retired});
  }
  function change(key: MppiKey, value: string) {
    edited = pending = true;
    draft = {...draft, [key]:value};
    const parsed = current();
    delay(Effect.void);
    if (!Object.keys(parsed.errors).length) {
      if (!save(parsed.config)) return;
      delay(Effect.delay(Effect.sync(commit), 500));
    }
    publish('编辑中');
  }
  function readRunning() {
    const plan = sample?.snapshot?.planning;
    if (busy || suspended || !plan?.config || !plan.mission_id || !save(plan.config)) return;
    delay(Effect.void);
    edited = pending = false;
    revision = {id:plan.mission_id, config_revision:plan.config_revision ?? 0};
    draft = tuningDraft(plan.config);
    publish('已生效');
  }
  const reset = () => { edited = pending = true; draft = tuningDraft(tuningForScale(scale)); commit(); };
  // A start/stop changes mission ownership. Retire every pending write to
  // the old task before posting the command, including a pending blur.
  function beginCommand() {
    retireWrites();
    submitted = {draft, token};
    suspended = true;
    publish(edited ? '编辑中' : '下次导航使用');
  }
  function endCommand(reply?: MissionReceipt | StopReceipt, enabled = false) {
    suspended = false;
    const previous = submitted;
    submitted = undefined;
    if (!reply || !previous) return;
    retireWrites();
    // The planner can still be echoing a retired mission. Edits made now
    // must never be dispatched as a configuration write to that mission.
    if (previous.token === token && (!enabled || !('id' in reply) || reply.id !== sample?.snapshot?.planning?.mission_id)) {
      superseded = previous.token;
      sample = null;
    }
    if (!enabled || !('id' in reply)) return publish('下次导航使用');
    revision = reply;
    edited = previous.draft !== draft;
    publish(edited ? '编辑中' : '等待规划器确认');
  }
  return {observe, change, commit, readRunning, reset, beginCommand, endCommand, current};
});
export type TuningSession = Effect.Success<ReturnType<typeof openTuning>>;
