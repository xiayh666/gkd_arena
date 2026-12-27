import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import {subscribe} from '../core/lifetime';
import {fromPromise,withDeadline} from '../core/tasks';
import type {AgentLink, InstalledProgram, ProgramEvent, ProgramMessage, ProgramRelease} from './agent';
import type {OpenAgent} from './agentUpdate';

export type ProgramChange =
  | {action:'install'; item:ProgramRelease}
  | {action:'activate'|'rollback'; item:InstalledProgram};
export type ProgramInventory = {arch:string; signer:string; items:readonly InstalledProgram[]};
export type ProgramSource = Uint8Array | File;
export type ProgramStep = {step:'checking'|'commit'|'verify'} | {step:'download'|'upload'; fraction:number};
export const unconfirmedProgram = '请求已提交，尚未确认设备版本。请重新读取程序清单。';
const errors = new Map([
  ['disabled','此 NUC 未开放车载程序管理。'],
  ['busy','NUC 正忙。请先断开其他调试、监视和更新连接。'],
  ['untrusted','设备拒绝了程序包的签名或架构。'],
  ['storage','设备无法访问程序存储，请检查服务目录与可用空间。'],
  ['invalid','设备拒绝了程序请求，请重新读取清单。'],
  ['rejected','设备拒绝了这次变更，请重新核对已安装版本。'],
  ['mismatch','程序包校验失败，请重新读取发行清单。'],
]);
export class ProgramRefusal extends Error {}
const malformed = '设备返回的程序状态不匹配，操作已中止。';
export const packetSize = 256 * 1024;
type Report = (step:ProgramStep) => void;

const login = (link: AgentLink) => withDeadline(Effect.scoped(Effect.gen(function*() {
  const connected = yield* Deferred.make<{arch:string;signer:string},Error>();
  yield* subscribe(() => link.subscribe(() => {
    const status = link.snapshot();
    if (status.phase === 'connected') {
      Deferred.doneUnsafe(connected, status.programs && status.programSigner && status.agent?.arch
        ? Effect.succeed({arch:status.agent.arch,signer:status.programSigner}) : Effect.fail(Error('此 NUC 未开放车载程序管理。请检查 Agent 版本、programUsers 和 programPublicKey。')));
    } else if (status.phase === 'offline') {
      Deferred.doneUnsafe(connected, Effect.fail(Error(status.error || 'NUC 连接已断开。')));
    }
  }));
  yield* link.connect('program');
  return yield* Deferred.await(connected);
})), 20_000);

// One request, one reply. Subscribing before send also handles an immediate
// refusal. A successful send is the only point that can mark a write uncertain.
function exchange(link:AgentLink, message:ProgramMessage|Uint8Array, submitted?:() => void) {
  return withDeadline(Effect.scoped(Effect.gen(function*() {
    const answer = yield* Deferred.make<ProgramEvent,Error>();
    yield* subscribe(() => link.listen(event => {
      if (event.type === 'program') {
        const reason = errors.get(event.state);
        Deferred.doneUnsafe(answer, reason ? Effect.fail(new ProgramRefusal(reason)) : Effect.succeed(event));
      } else Deferred.doneUnsafe(answer, Effect.fail(Error(event.type === 'offline' ? 'NUC 连接已断开。' : malformed)));
    }));
    if (!link.send(message)) return yield* Effect.fail(Error('无法发送程序请求。'));
    submitted?.();
    return yield* Deferred.await(answer);
  })), submitted ? 60_000 : 25_000);
}

const list = (link:AgentLink) => Effect.gen(function*() {
  const reply = yield* exchange(link,{type:'program.list'});
  if (reply.state !== 'listed') return yield* Effect.fail(Error(malformed));
  return reply.items;
});
const same = (left:ProgramRelease,right:ProgramRelease) => left.id === right.id &&
  left.version === right.version && left.arch === right.arch && left.sha256 === right.sha256 &&
  left.size === right.size && left.signer === right.signer && left.signature === right.signature;
export const supported = (item:ProgramRelease,arch:string) =>
  (arch === 'amd64' || arch === 'arm64') && (item.arch === 'any' || arch === item.arch);

export function acceptsChange(before:ProgramInventory, change:ProgramChange) {
  const {item,action} = change;
  const entry = before.items.find(p => p.id === item.id && p.version === item.version);
  if (!supported(item,before.arch) || item.signer !== before.signer) return false;
  if (action === 'install') return !entry;
  return !!entry && same(entry,item) && !entry.active && (action === 'rollback' ? entry.previous : !entry.previous);
}

function unchanged(before:ProgramInventory, current:ProgramInventory, id:string) {
  if (before.arch !== current.arch || before.signer !== current.signer) return false;
  const previous = before.items.filter(item => item.id === id);
  const next = current.items.filter(item => item.id === id);
  return previous.length === next.length && previous.every(old => next.some(item =>
    same(old,item) && old.active === item.active && old.previous === item.previous && old.installedAt === item.installedAt));
}

// A receipt alone cannot establish the result. Installation preserves the
// previous selection, and switching retains exactly the old selected version.
function matchesChange(before:ProgramInventory, change:ProgramChange, after:readonly InstalledProgram[]) {
  const {item,action} = change;
  const old = before.items.filter(p => p.id === item.id);
  const now = after.filter(p => p.id === item.id);
  if (action === 'install') {
    if (now.length !== old.length+1 || !now.some(p => same(p,item) && !p.active && !p.previous)) return false;
  } else if (now.length !== old.length) return false;
  return old.every(prior => now.some(p => same(p,prior) && p.installedAt === prior.installedAt &&
    (action === 'install' ? p.active === prior.active && p.previous === prior.previous :
      p.active === (p.version === item.version) && p.previous === prior.active)));
}

export const uploadProgram = Effect.fn('Vehicle.uploadProgram')(function*(
  link:AgentLink, release:ProgramRelease, data:ProgramSource, report:Report, submitted:() => void,
) {
  const size = data instanceof Uint8Array ? data.byteLength : data.size;
  if (size !== release.size) return yield* Effect.fail(Error('程序包大小不符。'));
  const ready = yield* exchange(link, {type:'program.install', release});
  if (ready.state !== 'receiving') return yield* Effect.fail(Error(malformed));
  for (let start = 0; start < release.size; start += packetSize) {
    const end = Math.min(start + packetSize, release.size);
    const chunk = data instanceof Uint8Array ? data.subarray(start,end) :
      new Uint8Array(yield* fromPromise(() => data.slice(start,end).arrayBuffer()));
    if (chunk.byteLength !== end-start) return yield* Effect.fail(Error('本地程序包读取不完整。'));
    const progress = yield* exchange(link,chunk);
    if (progress.state !== 'progress' || progress.bytes !== end)
      return yield* Effect.fail(Error('设备确认的接收进度不匹配，传输已中止。'));
    report({step:'upload',fraction:end/release.size});
  }
  const result = yield* exchange(link,{type:'program.commit',id:release.id,version:release.version},submitted);
  if (result.state !== 'installed') return yield* Effect.fail(Error(malformed));
});

// Check and each confirmed change use a fresh, short-lived independent
// connection. Never hold the NUC's exclusive program lock across a dialog.
export function inspectPrograms(open:OpenAgent, work?:{
  before:ProgramInventory; change:ProgramChange; data?:ProgramSource; report:Report; submitted:() => void;
}) {
  return Effect.scoped(Effect.gen(function*() {
    const link = yield* open;
    yield* Effect.addFinalizer(() => Effect.sync(() => link.disconnect()));
    const identity = yield* login(link);
    const checked = {...identity, items:yield* list(link)};
    if (!work) return checked;
    const {before,change,data,report,submitted} = work;
    const {action,item} = change;
    if (!unchanged(before,checked,item.id) || !acceptsChange(checked,change))
      return yield* Effect.fail(Error('设备或已安装版本发生变化，请重新读取程序清单。'));
    const {id,version} = item;
    if (action === 'install') {
      if (!data) return yield* Effect.fail(Error('未获取程序包。'));
      report({step:'upload',fraction:0});
      yield* uploadProgram(link,item,data,report,submitted);
    } else {
      const result = yield* exchange(link,{type:action === 'activate' ? 'program.activate' : 'program.rollback',
        id,version},submitted);
      if (result.state !== (action === 'activate' ? 'activated' : 'rolled_back'))
        return yield* Effect.fail(Error(malformed));
    }
    report({step:'verify'});
    const items = yield* Effect.mapError(list(link),() => Error(unconfirmedProgram));
    if (!matchesChange(checked,change,items))
      return yield* Effect.fail(Error(unconfirmedProgram));
    return {arch:identity.arch,signer:identity.signer,items};
  }));
}
