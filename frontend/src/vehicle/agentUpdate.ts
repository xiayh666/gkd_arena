import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import type * as Scope from 'effect/Scope';
import {attempt, fromPromise} from '../core/tasks';
import packages from '../../../deploy/site/agent.json';
import type {Connection} from '../downloads/connection';
import {hosted} from '../downloads/peer';
import type {AgentEvent,AgentInfo,AgentLink,AgentRelease} from './agent';
import {AgentUpdateError, confirmVersion, unconfirmed} from './agentUpdates';
export {uncertain} from './agentUpdates';

export type Arch=keyof typeof packages;
export const installers=packages;
export const archName={amd64:'x86_64',arm64:'ARM64'};
type Transport=Pick<AgentLink,'connect'|'disconnect'|'subscribe'|'listen'|'snapshot'|'send'>;
export type OpenAgent=Effect.Effect<Transport, Error, Scope.Scope>;
export type UpdateStatus={step:'download'|'login'|'upload'|'verify';fraction?:number}
  | {step:'commit';submitted:boolean;fraction?:undefined};
type Report=(state:UpdateStatus)=>void;
export type Offer={info?:AgentInfo;release?:AgentRelease;notice:string;available?:boolean;manual?:boolean};
const valid=/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/;
const rank=(v:string)=>v.split('.').reduce((n,part)=>n*1000000n+BigInt(part),0n);

export function compareRelease(info?:AgentInfo):Offer {
  if(!info||!info.managed)return {info,notice:'当前 Agent 未启用在线更新。请用正式安装包在 NUC 上执行一次 sudo ./install.sh --upgrade。',manual:true};
  if(!Object.hasOwn(packages,info.arch))return {info,notice:'没有适用于此系统架构的 Linux 发行包。'};
  const release=packages[info.arch as Arch].release;
  if(info.signer!==release.signer)return {info,notice:'设备信任的签名与发行包不一致。请先核对 NUC 的安装来源。'};
  if(!valid.test(info.version))return {info,notice:'无法识别当前版本，已停止更新。'};
  if(rank(info.version)>=rank(release.version))return {info,release,notice:info.version===release.version?
    '已是最新版本。':'已安装的版本更高，保持当前版本。'};
  return {info,release,available:true,notice:'仅重启 Arena Agent。请先断开该设备的调试和监视连接。'};
}

export function agentFile(arch:Arch,kind:'installer'|'release',progress:(done:number)=>void,
                          link: Pick<Connection, 'bytes'>) {
  const asset=packages[arch][kind];
  const suffix=kind==='installer'?'.tar.gz':'.bin';
  if(!hosted)return Effect.fail(Error('请在正式站获取已签名的发行包。'));
  return link.bytes('/agents/arena-agent-linux-'+arch+'-'+asset.sha256+suffix,{
    hash:asset.sha256,expected:asset.size,progress,
  });
}

function login(link: Transport) {
  const wait = Effect.gen(function*() {
    const result = yield* Deferred.make<AgentInfo | undefined, Error>();
    const subscribe = attempt(() => link.subscribe(() => {
      const status = link.snapshot();
      if (status.phase === 'connected') Deferred.doneUnsafe(result, Effect.succeed(status.agent));
      else if (status.phase === 'offline')
        Deferred.doneUnsafe(result, Effect.fail(Error(status.error || 'NUC 连接已断开。')));
    }));
    yield* Effect.acquireRelease(subscribe, unsubscribe => Effect.sync(unsubscribe));
    yield* link.connect();
    return yield* Deferred.await(result);
  });
  return Effect.timeoutOrElse(Effect.scoped(wait), {
    duration: 20_000, orElse: () => Effect.fail(Error('连接 NUC 超时，请确认设备在线。')),
  });
}

function withAgent<A>(open: OpenAgent, use: (link: Transport, info?: AgentInfo) => Effect.Effect<A, Error>) {
  return Effect.scoped(Effect.acquireUseRelease(
    open,
    link => Effect.flatMap(login(link), info => use(link, info)),
    link => Effect.sync(() => link.disconnect()),
  ));
}

export const checkAgent = (open: OpenAgent): Effect.Effect<Offer, Error> =>
  withAgent(open, (_, info) => Effect.succeed(compareRelease(info)));

const failure=new Map([
  ['busy','其他会话正在使用 NUC。断开终端和监视连接后再试。'],
  ['disabled','此设备未启用在线更新。'],
  ['untrusted','NUC 拒绝了发行包的签名或架构。'],
  ['not_newer','NUC 已安装相同或更高的版本。'],
  ['storage','NUC 无法写入备用程序，请检查可用空间和服务目录。'],
  ['mismatch','NUC 校验文件失败，当前程序保持不变。'],
  ['invalid','NUC 拒绝了更新数据，请重新检查版本。'],
]);
const chunkSize=256*1024;

// One acknowledgement per batch. The agent link splits each batch into
// smaller WebSocket frames. Never replay a write or send an SSH command.
export const sendRelease = Effect.fn('Vehicle.sendRelease')(function*(
  link: Transport, release: AgentRelease, bytes: Uint8Array, report: Report,
) {
  if (!bytes.byteLength || bytes.byteLength !== release.size)
    return yield* Effect.fail(Error('文件大小与发行清单不符。'));
  const timer = yield* FiberHandle.makeRuntime<never>();
  return yield* Effect.callback<void, Error>((resume, signal) => {
    let sent = 0, committed = false, done = false;
    let unsubscribe: (() => void) | undefined;
    function finish(error?: Error) {
      if (done) return;
      done = true;
      unsubscribe?.();
      resume(error ? Effect.fail(error) : Effect.void);
    }
    function watchdog() {
      timer(Effect.delay(Effect.sync(() => {
        finish(committed ? unconfirmed() : Error('NUC 确认超时，传输已停止。'));
      }), 16_500));
    }
    const send=(msg:Parameters<Transport['send']>[0])=>{
      watchdog();
      try {
        if(link.send(msg))return true;
      } catch { /* A refused frame did not enter the transport. */ }
      finish(Error('无法发送更新数据。'));
      return false;
    };
    let committing=false, immediate:AgentEvent|undefined;
    function receive(event:AgentEvent){
      if(done || signal.aborted)return;
      // AgentLink can emit offline synchronously before returning false.
      // Only a successfully accepted commit frame crosses the uncertainty
      // boundary. Hold a synchronous reply until that result is known.
      if(committing){immediate??=event;return;}
      if(event.type==='offline')return finish(committed?unconfirmed():Error(event.reason||'传输中断，尚未提交。'));
      if(event.type!=='update')return finish(committed?unconfirmed():Error('NUC 返回了意外的消息。'));
      const error=failure.get(event.state);
      if(error)return finish(new AgentUpdateError({kind:'rejected', message:error}));
      if(committed)return finish(event.state==='restarting'?undefined:unconfirmed());
      if(sent===0?event.state!=='receiving':(event.state!=='progress'||event.bytes!==sent))
        return finish(Error('传输确认偏移不匹配，已停止更新。'));
      report({step:'upload',fraction:sent/bytes.byteLength});
      // A progress observer can synchronously cancel or close this link.
      if(done || signal.aborted)return;
      if(sent===bytes.byteLength){
        report({step:'commit',submitted:false});
        if(done || signal.aborted)return;
        committing=true;
        committed=send({type:'update.commit'});
        committing=false;
        if(!committed || done || signal.aborted)return;
        report({step:'commit',submitted:true});
        if(immediate)receive(immediate);
      }else{
        const start=sent;
        sent=Math.min(sent+chunkSize,bytes.byteLength);
        send(bytes.subarray(start,sent));
      }
    }
    unsubscribe = link.listen(receive);
    if (!done) send({type:'update.begin', release});
    else unsubscribe();
    return Effect.sync(() => { done = true; unsubscribe?.(); });
  });
}, Effect.scoped);

function releaseBytes(target: AgentRelease, report: Report, link: Pick<Connection, 'bytes'>, local?: File) {
  return Effect.gen(function*() {
    report({step:'download', fraction:0});
    if (local && local.size !== target.size) return yield* Effect.fail(Error('请选择对应架构和版本的 .bin 文件。'));
    const data = yield* (local ? fromPromise(() => local.arrayBuffer()) :
      agentFile(target.arch as Arch, 'release',
        count => report({step:'download', fraction:count / target.size}), link));
    const digest = yield* fromPromise(() => crypto.subtle.digest('SHA-256', data));
    const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    if (data.byteLength !== target.size || hash !== target.sha256)
      return yield* Effect.fail(Error('程序摘要与发行清单不符。'));
    return new Uint8Array(data);
  });
}

export function installAgent(open: OpenAgent, prior: AgentInfo, report: Report,
                             resources: Pick<Connection, 'bytes'>, local?: File): Effect.Effect<Offer, Error> {
  return Effect.gen(function*() {
    const offer = compareRelease(prior);
    if (!offer.available || !offer.release) return yield* Effect.fail(Error(offer.notice));
    const target = offer.release;
    const bytes = yield* releaseBytes(target, report, resources, local);
    report({step:'login'});
    yield* withAgent(open, (link, current) => {
      if (!current?.managed || current.version !== prior.version ||
          current.arch !== prior.arch || current.signer !== prior.signer)
        return Effect.fail(Error('设备或版本已变化，请重新检查。'));
      return sendRelease(link, target, bytes, report);
    });
    report({step:'verify'});
    yield* Effect.sleep(2500);
    // A fresh session must confirm activation. Neither availability nor a
    // restarting acknowledgement is evidence of the installed version.
    const result = yield* Effect.mapError(checkAgent(open), unconfirmed);
    yield* confirmVersion(target, result);
    return {...result, notice:'已重启并确认运行版本 ' + target.version + '。'};
  });
}
