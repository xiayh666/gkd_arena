import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {listen} from '../core/lifetime';
import {attempt, fromPromise, withDeadline} from '../core/tasks';
import type {Connection} from '../downloads/connection';
import type {OpenAgent} from './agentUpdate';
import {programCatalog, readRelease, type ProgramRelease} from './programProtocol';
import {
  acceptsChange, inspectPrograms, ProgramRefusal, unconfirmedProgram,
  type ProgramChange, type ProgramInventory, type ProgramStep, type ProgramSource,
} from './programTransfer';

export interface ProgramPorts {
  readonly events:EventTarget;
  readonly open:OpenAgent;
  readonly resources?:Pick<Connection,'json'|'bytes'>;
}
export class ProgramHost extends Context.Service<ProgramHost,ProgramPorts>()('arena/ProgramHost') {}
export type ProgramState = {
  readonly inventory?:ProgramInventory;
  readonly offers?:readonly ProgramRelease[];
  readonly local?:ProgramRelease;
  readonly progress?:ProgramStep | {step:'local'|'catalog'};
  readonly notice?:string;
  readonly error?:string;
};
export const idlePrograms:ProgramState = {};

export const localProgram = Effect.fn('Vehicle.localProgram')(function*(files:readonly File[]) {
  const manifest = files.find(file => /\.json$/i.test(file.name));
  const archive = files.find(file => /\.tar\.gz$/i.test(file.name));
  if (files.length !== 2 || !manifest || !archive || manifest.size > 2048)
    return yield* Effect.fail(Error('请同时选择一个签名清单 .json 和一个程序包 .tar.gz。'));
  const text = yield* fromPromise(() => manifest.text());
  const parsed = yield* Effect.mapError(attempt(() => JSON.parse(text)), () => Error('签名清单不是有效的 JSON。'));
  const release = Option.getOrUndefined(readRelease(parsed));
  if (!release) return yield* Effect.fail(Error('签名清单格式无效。'));
  if (release.size !== archive.size) return yield* Effect.fail(Error('程序包大小与签名清单不符。'));
  return {release,archive};
});

export function programSource(item:ProgramRelease, resources:ProgramPorts['resources'], archive:File|undefined,
                             progress:(n:number) => void) {
  return Effect.gen(function*() {
    if (archive) {
      if (archive.size !== item.size) return yield* Effect.fail(Error('程序包大小不符。'));
      // Bound memory on a local install. The immutable File is read a second
      // time in small pieces only after the Agent has accepted its manifest.
      const hash = sha256.create();
      const chunk = 1 << 20;
      for (let offset=0; offset<archive.size; offset+=chunk) {
        const bytes = yield* fromPromise(() => archive.slice(offset,offset+chunk).arrayBuffer());
        hash.update(new Uint8Array(bytes));
        progress((offset+bytes.byteLength)/archive.size);
      }
      if (bytesToHex(hash.digest()) !== item.sha256)
        return yield* Effect.fail(Error('程序包摘要与签名清单不符，未传至 NUC。'));
      return archive;
    }
    if (!resources) return yield* Effect.fail(Error('没有选中可用的程序包。'));
    // ResourceLink verifies the expected digest during transfer.
    const buffer = yield* resources.bytes('/programs/'+item.id+'-'+item.arch+'-'+item.sha256+'.tar.gz',
      {expected:item.size,hash:item.sha256,progress:n => progress(n/item.size)});
    if (buffer.byteLength !== item.size) return yield* Effect.fail(Error('程序包大小不符。'));
    return new Uint8Array(buffer);
  });
}

const makePrograms = Effect.gen(function*() {
  const {open,resources,events} = yield* ProgramHost;
  const state = yield* SubscriptionRef.make<ProgramState>(idlePrograms);
  const current = () => SubscriptionRef.getUnsafe(state);
  const patch = (value:Partial<ProgramState>) => SubscriptionRef.update(state, before => ({...before,...value}));
  const callback = yield* FiberSet.makeRuntime();
  const operation = yield* FiberHandle.make<void,never>();
  const run = yield* FiberHandle.runtime(operation)();
  let archive:File|undefined, disposed = false;
  type Owner = {submitted:boolean; cancelled:boolean};
  let owner:Owner|undefined;
  type Reporter = (value:ProgramStep) => void;
  function perform(progress:NonNullable<ProgramState['progress']>,
    work:(report:Reporter, submitted:() => void) => Effect.Effect<Partial<ProgramState>,Error>,
    invalidate:Partial<ProgramState> = {}) {
    return Effect.gen(function*() {
      if (disposed || owner) return;
      const live:Owner = {submitted:false,cancelled:false};
      owner = live;
      const currentOwner = () => !disposed && owner === live && !live.cancelled;
      yield* patch({...invalidate,progress,error:undefined,notice:undefined});
      if (!currentOwner()) return;
      const report:Reporter = progress => {
        if (currentOwner()) callback(SubscriptionRef.update(state, snapshot =>
          currentOwner() ? {...snapshot,progress} : snapshot));
      };
      const submitted = () => {live.submitted = true; report({step:'commit'});};
      const job = run(Effect.gen(function*() {
        const result = yield* Effect.result(work(report,submitted));
        if (!currentOwner()) return;
        owner = undefined;
        if (result._tag === 'Success') return yield* patch({...result.success,progress:undefined});
        const reason = result.failure;
        yield* patch({progress:undefined,error:live.submitted && !(reason instanceof ProgramRefusal)
          ? unconfirmedProgram : reason.message || '本次请求未完成。'});
      }));
      if (disposed || live.cancelled) yield* Fiber.interrupt(job);
      else yield* Fiber.await(job);
    });
  }
  const check = () => perform({step:'checking'},() =>
    Effect.map(inspectPrograms(open), inventory => ({inventory})), {inventory:undefined});
  // The private catalog is an independent optional read. A missing grant
  // or a failed download cannot revoke local installation or rollback.
  const catalog = () => !resources ? Effect.void : perform({step:'catalog'}, () => Effect.gen(function*() {
    const raw = yield* Effect.mapError(withDeadline(resources.json('/programs/index.json',{limit:256<<10}),20_000),
      () => Error('服务器程序目录不可用。仍可选择本地签名包或管理已装版本。'));
    const offers = programCatalog(raw);
    if (!offers) return yield* Effect.fail(Error('服务器程序清单格式无效。'));
    return {offers};
  }), {offers:undefined});
  const choose = (files:readonly File[]) => perform({step:'local'}, () => Effect.gen(function*() {
    archive = undefined;
    const pair = yield* localProgram(files);
    archive = pair.archive;
    return {local:pair.release};
  }), {local:undefined});
  const apply = (change:ProgramChange) => Effect.suspend(() => {
    const {inventory,offers,local} = current();
    if (!inventory || owner || disposed || !acceptsChange(inventory,change)) return Effect.void;
    const {action,item} = change;
    const file = item === local ? archive : undefined;
    if (action === 'install' && !file && !offers?.includes(item)) return Effect.void;
    return perform({step:'checking'}, (report,submitted) => Effect.gen(function*() {
      let data:ProgramSource|undefined;
      if (action === 'install') {
        report({step:'download',fraction:0});
        data = yield* programSource(item,resources,file,fraction => report({step:'download',fraction}));
        report({step:'checking'});
      }
      const verified = yield* inspectPrograms(open,{before:inventory,change,data,report,submitted});
      const notice = item.id+' '+item.version+(action === 'install' ? ' 已安装，尚未设为当前。'
        : action === 'activate' ? ' 已设为当前版本。' : ' 已恢复为当前版本。');
      if (file) archive = undefined;
      return {inventory:verified,notice,...(file ? {local:undefined} : {})};
    }), {inventory:undefined});
  });
  const cancel = Effect.uninterruptible(Effect.gen(function*() {
    const live = owner;
    if (!live || disposed || live.cancelled) return;
    live.cancelled = true;
    yield* FiberHandle.clear(operation);
    if (owner !== live || disposed) return;
    owner = undefined;
    yield* patch({progress:undefined,error:live.submitted ? unconfirmedProgram : undefined});
  }));
  yield* listen(events,'pagehide', () => {callback(cancel);});
  yield* Effect.addFinalizer(() => Effect.sync(() => {disposed = true; archive = owner = undefined;}));
  return {changes:SubscriptionRef.changes(state),snapshot:SubscriptionRef.get(state),check,catalog,choose,apply,cancel};
});
export class VehiclePrograms extends Context.Service<VehiclePrograms,Effect.Success<typeof makePrograms>>()('arena/VehiclePrograms') {}
export const programsLayer = Layer.effect(VehiclePrograms,makePrograms);
