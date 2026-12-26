import * as Context from 'effect/Context';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {listen} from '../core/lifetime';
import type {AgentInfo, AgentRelease} from './agent';
import type {Arch, Offer, UpdateStatus} from './agentUpdate';

export const uncertain='已提交更新，尚未确认运行版本。请稍后重新检查。';
export class AgentUpdateError extends Data.TaggedError('AgentUpdateError')<{
  readonly kind: 'check' | 'installer' | 'transfer' | 'rejected' | 'unconfirmed' | 'version';
  readonly message: string;
}> {}
export const unconfirmed = () => new AgentUpdateError({kind:'unconfirmed', message:uncertain});

export function confirmVersion(target: AgentRelease, checked: Offer) {
  const info = checked.info;
  if (!info?.managed || info.arch !== target.arch || info.signer !== target.signer || info.version !== target.version)
    return Effect.fail(new AgentUpdateError({kind:'version', message:'重连后未确认目标版本，设备可能已回退。请重新检查。'}));
  return Effect.succeed(checked);
}

export interface UpdatePorts {
  readonly events: EventTarget;
  readonly device?: {
    readonly localFile: boolean;
    check(): Effect.Effect<Offer, Error>;
    install(previous: AgentInfo, progress: (status: UpdateStatus) => void, file?: File): Effect.Effect<Offer, Error>;
  };
  installer(arch: Arch, progress: (fraction: number) => void): Effect.Effect<string, Error>;
}
export class AgentUpdateHost extends Context.Service<AgentUpdateHost, UpdatePorts>()('arena/AgentUpdateHost') {}

type Progress = UpdateStatus | {step:'check'; fraction?:undefined} | {step:'installer'; arch:Arch; fraction:number};
export interface UpdateSnapshot {
  readonly offer?: Offer;
  readonly progress?: Progress;
  readonly fileName?: string;
  readonly saved?: string;
  readonly error?: AgentUpdateError;
  readonly outcome: 'idle' | 'cancelled' | 'failed' | 'submitted' | 'unconfirmed' | 'verified';
}
export const idleUpdates: UpdateSnapshot = {outcome:'idle'};

const makeUpdates = Effect.gen(function*() {
  const host = yield* AgentUpdateHost;
  const state = yield* SubscriptionRef.make<UpdateSnapshot>(idleUpdates);
  const current = () => SubscriptionRef.getUnsafe(state);
  const patch = (values: Partial<UpdateSnapshot>) =>
    SubscriptionRef.update(state, before => ({...before, ...values}));
  const callback = yield* FiberSet.makeRuntime();
  const operation = yield* FiberHandle.make<void, never>();
  const run = yield* FiberHandle.runtime(operation)();
  let file: File | undefined;
  let disposed = false;
  type Kind = 'check' | 'transfer' | 'installer';
  type Owner = {submitted:boolean; cancelling:boolean};
  let active: Owner | undefined;

  // A new check is the only way back to an installable offer. Operation
  // ownership is reserved before invoking any synchronous port callback.
  const perform = (kind: Kind, initial: UpdateSnapshot,
    work: (report: (value: Progress) => void) => Effect.Effect<UpdateSnapshot, Error>,
  ) => Effect.gen(function*() {
    if (disposed || active) return;
    const owner: Owner = {submitted:false, cancelling:false};
    const currentOwner = () => active === owner && !owner.cancelling;
    active = owner;
    file = undefined;
    yield* SubscriptionRef.set(state, initial);
    if (!currentOwner()) return;
    const report = (progress: Progress) => {
      if (!currentOwner()) return;
      if (progress.step === 'verify' || (progress.step === 'commit' && progress.submitted))
        owner.submitted = true;
      callback(patch({progress, outcome:owner.submitted ? 'submitted' : 'idle'}));
    };
    const result = work(report).pipe(Effect.matchEffect({
      onSuccess: next => {
        if (!currentOwner()) return Effect.void;
        active = undefined;
        return SubscriptionRef.set(state, next);
      },
      onFailure: reason => {
        if (!currentOwner()) return Effect.void;
        active = undefined;
        const error = reason instanceof AgentUpdateError ? reason : owner.submitted ? unconfirmed()
          : new AgentUpdateError({kind, message:reason.message || '操作失败，请稍后再试。'});
        const needsCheck = error.kind === 'unconfirmed' || error.kind === 'version';
        return patch({progress:undefined, error, outcome:needsCheck ? 'unconfirmed' : 'failed'});
      },
    }));
    const fiber = run(result);
    // A port may synchronously emit pagehide before run registers the fiber.
    if (owner.cancelling || disposed) yield* Fiber.interrupt(fiber);
    else yield* Fiber.await(fiber);
  });

  const check = Effect.fn('Agent.check')(function*() {
    const device = host.device;
    if (!device) return;
    yield* perform('check', {progress:{step:'check'}, outcome:'idle'}, () =>
      Effect.map(device.check(), offer => ({offer, outcome:'idle' as const})));
  });
  const choose = (selected?: File) => Effect.suspend(() => {
    if (!host.device?.localFile || !current().offer?.available || active || disposed) return Effect.void;
    file = selected;
    return patch({fileName:selected?.name});
  });
  const install = Effect.fn('Agent.install')(function*() {
    const device = host.device, offer = current().offer, selected = file;
    if (!device || !offer?.available || !offer.info || !offer.release || (device.localFile && !selected)) return;
    const previous = offer.info, target = offer.release;
    const used = {...offer, available:false, notice:''};
    yield* perform('transfer', {offer:used, progress:{step:'download', fraction:0}, outcome:'idle'}, report =>
      Effect.gen(function*() {
        const checked = yield* device.install(previous, report, selected);
        yield* confirmVersion(target, checked);
        return {offer:checked, outcome:'verified' as const};
      }));
  });
  const download = Effect.fn('Agent.installer')(function*(arch: Arch) {
    if (host.device) return;
    const progress = (fraction: number) => ({step:'installer' as const, arch, fraction});
    yield* perform('installer', {progress:progress(0), outcome:'idle'}, report =>
      Effect.map(host.installer(arch, fraction => report(progress(fraction))), saved => ({saved, outcome:'idle' as const})));
  });
  const cancel = Effect.fn('Agent.cancel')(function*() {
    if (!active || active.cancelling || disposed) return;
    const owner = active;
    owner.cancelling = true;
    yield* FiberHandle.clear(operation);
    if (disposed || active !== owner) return;
    active = undefined;
    const {submitted} = owner;
    yield* patch({progress:undefined, outcome:submitted ? 'unconfirmed' : 'cancelled',
      error:submitted ? unconfirmed() : undefined});
  }, Effect.uninterruptible);
  const clearDownload = Effect.suspend(() =>
    !active && !disposed && !host.device ? SubscriptionRef.set(state, idleUpdates) : Effect.void);

  yield* Effect.addFinalizer(() => Effect.sync(() => { disposed = true; active = file = undefined; }));
  yield* listen(host.events, 'pagehide', () => { callback(cancel()); });
  return {
    changes:SubscriptionRef.changes(state), snapshot:SubscriptionRef.get(state),
    check, choose, install, download, cancel, clearDownload,
  };
});
export class AgentUpdates extends Context.Service<AgentUpdates, Effect.Success<typeof makeUpdates>>()('arena/AgentUpdates') {}
export const agentUpdatesLayer = Layer.effect(AgentUpdates, makeUpdates);
