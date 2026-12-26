import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import {attempt, fromPromise, run} from '../core/tasks';
import packages from '../../../deploy/site/agent.json';
import {hosted,peer} from '../downloads/peer';
import type {AgentInfo,AgentLink,AgentRelease} from './agent';

export type Arch=keyof typeof packages;
export const installers=packages;
export const archName={amd64:'x86_64',arm64:'ARM64'};
type Transport=Pick<AgentLink,'connect'|'disconnect'|'subscribe'|'listen'|'snapshot'|'send'>;
type Open=()=>Transport;
export type UpdateStatus={step:'download'|'login'|'upload'|'commit'|'verify';fraction?:number};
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

export function agentFile(arch:Arch,kind:'installer'|'release',signal:AbortSignal,progress:(done:number)=>void) {
  const asset=packages[arch][kind];
  const suffix=kind==='installer'?'.tar.gz':'.bin';
  if(!hosted)throw Error('请在正式站获取已签名的发行包。');
  return peer.buffer('/agents/arena-agent-linux-'+arch+'-'+asset.sha256+suffix,{
    hash:asset.sha256,expected:asset.size,signal,progress,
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
    yield* fromPromise(() => link.connect());
    return yield* Deferred.await(result);
  });
  return Effect.timeoutOrElse(Effect.scoped(wait), {
    duration: 20_000, orElse: () => Effect.fail(Error('连接 NUC 超时，请确认设备在线。')),
  });
}

function withAgent<A>(open: Open, use: (link: Transport, info?: AgentInfo) => Effect.Effect<A, Error>) {
  return Effect.acquireUseRelease(
    attempt(open),
    link => Effect.flatMap(login(link), info => use(link, info)),
    link => Effect.sync(() => link.disconnect()),
  );
}

const inspect = (open: Open) => withAgent(open, (_, info) => Effect.succeed(compareRelease(info)));

export function checkAgent(open: Open, signal: AbortSignal) {
  return run(inspect(open), signal);
}

const failure=new Map([
  ['busy','其他会话正在使用 NUC。断开终端和监视连接后再试。'],
  ['disabled','此设备未启用在线更新。'],
  ['untrusted','NUC 拒绝了发行包的签名或架构。'],
  ['not_newer','NUC 已安装相同或更高的版本。'],
  ['storage','NUC 无法写入备用程序，请检查可用空间和服务目录。'],
  ['mismatch','NUC 校验文件失败，当前程序保持不变。'],
  ['invalid','NUC 拒绝了更新数据，请重新检查版本。'],
]);
const uncertain='已提交更新，尚未确认运行版本。请稍后重新检查。';
const chunkSize=256*1024;

// One acknowledgement per batch. The agent link splits each batch into
// smaller WebSocket frames. Never replay a write or send an SSH command.
export function sendRelease(link:Transport,release:AgentRelease,bytes:Uint8Array,signal:AbortSignal,report:Report){
  signal.throwIfAborted();
  if(bytes.byteLength!==release.size)throw Error('文件大小与发行清单不符。');
  return new Promise<void>((resolve,reject)=>{
    let sent=0,committed=false,done=false;
    let timer:ReturnType<typeof setTimeout>;
    const abort=()=>finish(Error(committed?uncertain:'已取消传输。'));
    const watchdog=()=>{
      clearTimeout(timer);
      timer=setTimeout(()=>finish(Error(committed?uncertain:'NUC 确认超时，传输已停止。')),16500);
    };
    const send=(msg:Parameters<Transport['send']>[0])=>{
      watchdog();
      if(!link.send(msg))finish(Error(committed?uncertain:'无法发送更新数据。'));
    };
    const unsubscribe=link.listen(event=>{
      if(done)return;
      if(event.type==='offline')return finish(Error(committed?uncertain:(event.reason||'传输中断，尚未提交。')));
      if(event.type!=='update')return finish(Error('NUC 返回了意外的消息。'));
      const error=failure.get(event.state);
      if(error)return finish(Error(error));
      if(committed)return finish(event.state==='restarting'?undefined:Error(uncertain));
      if(sent===0?event.state!=='receiving':(event.state!=='progress'||event.bytes!==sent))
        return finish(Error('传输确认偏移不匹配，已停止更新。'));
      report({step:'upload',fraction:sent/bytes.byteLength});
      if(sent===bytes.byteLength){
        committed=true;
        report({step:'commit'});
        send({type:'update.commit'});
      }else{
        const start=sent;
        sent=Math.min(sent+chunkSize,bytes.byteLength);
        send(bytes.subarray(start,sent));
      }
    });
    function finish(error?:Error){
      if(done)return;
      done=true;clearTimeout(timer);unsubscribe();signal.removeEventListener('abort',abort);
      if(error)reject(error);else resolve();
    }
    signal.addEventListener('abort',abort,{once:true});
    send({type:'update.begin',release});
  });
}

function releaseBytes(target: AgentRelease, report: Report, local?: File) {
  return Effect.gen(function*() {
    report({step:'download', fraction:0});
    if (local && local.size !== target.size) return yield* Effect.fail(Error('请选择对应架构和版本的 .bin 文件。'));
    const data = yield* fromPromise(signal => local ? local.arrayBuffer() :
      agentFile(target.arch as Arch, 'release', signal,
        count => report({step:'download', fraction:count / target.size})));
    const digest = yield* fromPromise(() => crypto.subtle.digest('SHA-256', data));
    const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    if (data.byteLength !== target.size || hash !== target.sha256)
      return yield* Effect.fail(Error('程序摘要与发行清单不符。'));
    return new Uint8Array(data);
  });
}

export function installAgent(open: Open, prior: AgentInfo, signal: AbortSignal, report: Report, local?: File) {
  let committed = false;
  const update = Effect.gen(function*() {
    const offer = compareRelease(prior);
    if (!offer.available || !offer.release) return yield* Effect.fail(Error(offer.notice));
    const target = offer.release;
    const bytes = yield* releaseBytes(target, report, local);
    report({step:'login'});
    yield* withAgent(open, (link, current) => {
      if (!current?.managed || current.version !== prior.version ||
          current.arch !== prior.arch || current.signer !== prior.signer)
        return Effect.fail(Error('设备或版本已变化，请重新检查。'));
      return fromPromise(abort => sendRelease(link, target, bytes, abort, status => {
        if (status.step === 'commit') committed = true;
        report(status);
      }));
    });
    report({step:'verify'});
    yield* Effect.sleep(2500);
    // A fresh session must confirm activation. Neither availability nor a
    // restarting acknowledgement is evidence of the installed version.
    const result = yield* Effect.mapError(inspect(open), () => Error(uncertain));
    if (!result.info?.managed || result.info.version !== target.version ||
        result.info.arch !== target.arch || result.info.signer !== target.signer)
      return yield* Effect.fail(Error('重连后未确认目标版本，设备可能已回退。请重新检查。'));
    return {...result, notice:'已重启并确认运行版本 ' + target.version + '。'};
  });
  return run(update, signal).catch(error => {
    if (committed && signal.aborted) throw Error(uncertain);
    throw error;
  });
}
