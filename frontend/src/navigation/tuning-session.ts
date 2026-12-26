import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import {latestWrites} from '../core/latestWrites';
import {missionIdentity, type MissionClient, type MissionReceipt} from './mission';
import {activeNavigationStates, mppiDefaults, parseTuning, tuningDraft,
  type MppiConfig, type MppiDraft, type MppiKey} from './navigation-tuning';
import type {NavigationResult} from './navigation-view';

type Phase = '下次导航使用' | '已生效' | '编辑中' | '参数有误' | '保存失败' | '应用中' | '运行参数已更新' | '等待规划器确认' | '应用失败';
export interface TuningState {draft: MppiDraft; state: Phase; busy: boolean}
export const initialTuning: TuningState = {draft: tuningDraft(mppiDefaults), state: '下次导航使用', busy: false};
interface Options {
  submit: MissionClient;
  read(): string | null;
  save(value: string): void;
  publish(state: TuningState): void;
  error(message: string): void;
}
const same = (a: MppiConfig, b: MppiConfig) =>
  Object.keys(mppiDefaults).every(key => a[key as MppiKey] === b[key as MppiKey]);

function load(options: Options) {
  try {
    const local = JSON.parse(options.read() || 'null');
    if (!local) return;
    const parsed = parseTuning(tuningDraft({...mppiDefaults, ...local}));
    if (!Object.keys(parsed.errors).length) return parsed.config;
  } catch { /* Storage is optional. */ }
}

export const openTuning = Effect.fn('Navigation.openTuning')(function*(options: Options) {
  const delay = yield* FiberHandle.makeRuntime<never>();
  let stored = load(options);
  let draft = tuningDraft(stored ?? mppiDefaults);
  let phase: Phase = '下次导航使用';
  let edited = false, busy = false;
  let sample: NavigationResult | null = null, token = '';
  let revision: MissionReceipt | undefined;
  let accepted: (MissionReceipt & {config: MppiConfig}) | undefined;
  const publish = (state: Phase) => {
    phase = state;
    options.publish({draft, state, busy});
  };
  const save = (config: MppiConfig) => {
    try {
      options.save(JSON.stringify(config));
      stored = config;
      return true;
    } catch {
      publish('保存失败');
      options.error('浏览器无法保存导航参数');
      return false;
    }
  };
  const apply = yield* latestWrites(
    ({config, identity}: {config: MppiConfig; identity: string}) => Effect.gen(function*() {
      const plan = sample?.available ? sample.snapshot?.planning : null;
      if (identity !== token || !plan?.mission_id || !activeNavigationStates.has(plan.state)) return;
      if (plan.config && same(plan.config, config)) return publish('已生效');
      if (accepted && accepted.id === plan.mission_id &&
          (plan.config_revision ?? 0) < accepted.config_revision && same(accepted.config, config))
        return publish('等待规划器确认');
      busy = true;
      publish('应用中');
      const result = yield* options.submit(sample, {
        enabled:true, route:plan.route, config, expected_mission_id:plan.mission_id,
        expected_config_revision: revision?.id === plan.mission_id
          ? revision.config_revision : plan.config_revision ?? 0,
      });
      if (identity !== token) return;
      revision = result;
      accepted = {...result, config};
      busy = false;
      publish(same(config, parseTuning(draft).config) ? '等待规划器确认' : '编辑中');
    }),
    (error, request) => {
      if (request.identity !== token) return;
      busy = false;
      delay(Effect.void);
      publish('应用失败');
      options.error(error.message || '参数更新失败');
    },
  );

  function observe(value: NavigationResult | null) {
    sample = value;
    const plan = value?.available ? value.snapshot?.planning : null;
    const next = missionIdentity(value) + ':' + (plan?.mission_id ?? '');
    if (token !== next) {
      token = next;
      delay(Effect.void);
      busy = false;
      revision = accepted = undefined;
      publish(edited ? '编辑中' : '下次导航使用');
    }
    if (plan?.mission_id && (!edited || revision?.id !== plan.mission_id))
      revision = {id:plan.mission_id, config_revision:plan.config_revision ?? 0};
    if (!plan?.config) return;
    const profile = plan.config;
    if (edited) {
      const equal = same(profile, parseTuning(draft).config);
      if (phase === '等待规划器确认' && revision && plan.mission_id === revision.id &&
          plan.config_revision === revision.config_revision && equal) publish('已生效');
      else if (phase === '已生效' && !equal) publish('运行参数已更新');
      return;
    }
    if (!activeNavigationStates.has(plan.state)) {
      if (!stored || plan.sampling === 'sac_mecanum_pretrained') {
        const {max_speed, acceleration, radius, tolerance} = profile;
        draft = tuningDraft(plan.sampling === 'mppi_database_profile' ? {...mppiDefaults, ...profile}
          : {...parseTuning(draft).config, max_speed, acceleration, radius, tolerance});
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
    if (!edited) return;
    const {config, errors} = parseTuning(draft);
    if (Object.keys(errors).length) return publish('参数有误');
    if (!save(config)) return;
    const plan = sample?.available ? sample.snapshot?.planning : null;
    if (!plan?.mission_id || !activeNavigationStates.has(plan.state)) return publish('下次导航使用');
    apply({config, identity:token});
  }
  function change(key: MppiKey, value: string) {
    edited = true;
    draft = {...draft, [key]:value};
    const parsed = parseTuning(draft);
    delay(Effect.void);
    if (!Object.keys(parsed.errors).length) {
      if (!save(parsed.config)) return;
      delay(Effect.delay(Effect.sync(commit), 500));
    }
    publish('编辑中');
  }
  function readRunning() {
    const plan = sample?.snapshot?.planning;
    if (!plan?.config || !plan.mission_id || !save(plan.config)) return;
    delay(Effect.void);
    edited = false;
    revision = {id:plan.mission_id, config_revision:plan.config_revision ?? 0};
    draft = tuningDraft(plan.config);
    publish('已生效');
  }
  const reset = () => { edited = true; draft = tuningDraft(mppiDefaults); commit(); };
  const markStarted = (reply: MissionReceipt) => { revision = reply; publish('等待规划器确认'); };
  return {observe, change, commit, readRunning, reset, markStarted};
});
export type TuningSession = Effect.Success<ReturnType<typeof openTuning>>;
