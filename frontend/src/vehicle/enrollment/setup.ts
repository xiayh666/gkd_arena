import * as Effect from 'effect/Effect';
import {attempt,fromPromise} from '../../core/tasks';
import {ResourceLink} from '../../downloads/connection';
import {hosted} from '../../downloads/peer';
import {SaveDestination} from '../../downloads/transfer';
import {agentFile,installers,type Arch} from '../agentUpdate';
import {validOperator} from '../registry';
import {validOrigin} from './invitation';
import {lanIP,type VerifiedAccess} from './profile';
import {previewAgent} from './local-agents';

export type SetupAction='install'|'allow'|'renew';
export type SetupInput={
  host:string;user:string;action:SetupAction;arch:Arch;origin:string;allowOrigin:boolean;format:'ssh'|'nuc';
  existing?:VerifiedAccess;
};
export type PackageInfo={size:number;sha256:string;binary:string;arch:Arch;source:string};
export type Package={info:PackageInfo;data:ArrayBuffer};
export const officialSite='https://arena.xiayh.com.cn';
const sizeLimit=24*1024*1024;

export function safeSetup(input:SetupInput){
  const host=lanIP(input.host);
  if(!host||!validOperator(input.user)||!validOrigin(input.origin)||
    !['install','allow','renew'].includes(input.action)||!['ssh','nuc'].includes(input.format)||
    !['amd64','arm64'].includes(input.arch))throw Error('请检查局域网 IP、普通 SSH 账号和网页来源。');
  return {host,user:input.user,action:input.action,origin:input.origin,
    allowOrigin:input.action==='install'&&input.origin!==officialSite&&input.allowOrigin===true};
}

export function installerKind(arch:Arch){
  return hosted?'hosted':previewAgent(arch)?'preview':'file';
}

const receivePackage=Effect.fn('Vehicle.receiveInstaller')(function*(arch:Arch,file?:File){
  const local=!hosted&&previewAgent(arch);
  const official=installers[arch];
  const {size,sha256}=local||official.installer;
  if(!Number.isSafeInteger(size)||size<1||size>sizeLimit)return yield* Effect.fail(Error('安装包大小不符合要求。'));
  let data:ArrayBuffer;
  if(hosted){
    data=yield* agentFile(arch,'installer',()=>{},yield* ResourceLink);
  }else if(local){
    data=yield* fromPromise(async signal=>{
      const res=await fetch(local.url,{signal,mode:'same-origin',redirect:'error'});
      if(!res.ok||Number(res.headers.get('content-length'))>sizeLimit)throw Error('本地安装包不可用。');
      return res.arrayBuffer();
    });
  }else{
    if(!file||file.size!==size)return yield* Effect.fail(Error('请选择与当前发行版和架构匹配的 Agent 安装包。'));
    data=yield* fromPromise(()=>file.arrayBuffer());
  }
  return {data,info:{arch,size,sha256,binary:local?local.binary:official.release.sha256,
    source:local?'本机开发构建（不支持在线更新）':'Arena Agent '+official.release.version}};
});

async function hash(data:ArrayBuffer){
  const digest=await crypto.subtle.digest('SHA-256',data);
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
function base64(data:Uint8Array){
  // Each chunk has a multiple of three bytes, so only the last has padding.
  const parts=[];
  for(let pos=0;pos<data.length;pos+=12288)
    parts.push(btoa(String.fromCharCode(...data.subarray(pos,pos+12288))));
  return parts.join('\n');
}

export async function buildSetup(input:SetupInput,pack?:Package){
  const settings=safeSetup(input);
  const {host,user,origin,action}=settings;
  if(action==='install'){
    if(!pack||pack.info.arch!==input.arch||pack.data.byteLength!==pack.info.size||!pack.info.size||
      pack.info.size>sizeLimit||!/^[0-9a-f]{64}$/.test(pack.info.binary)||await hash(pack.data)!==pack.info.sha256)
      throw Error('Agent 安装包校验失败，请重新下载。');
  }else if(pack)throw Error('维护操作不需要安装包。');
  const [zip,{constraintsHex,inspectAccess},lan,main]=await Promise.all([
    import('fflate'),import('./certificates'),import('../../../../services/arena-agent/lan.py?raw'),
    import('../../../../services/arena-agent/enroll.py?raw'),
  ]);
  const existing=action==='allow'&&input.existing;
  const checked=existing?await inspectAccess(JSON.stringify(existing.profile)):undefined;
  if(checked&&(checked.profile.host!==host||checked.fingerprint!==input.existing?.fingerprint))
    throw Error('接入记录与所选设备不符，请重新核对。');
  const info=pack?.info;
  const config=JSON.stringify({...settings,constraints:constraintsHex(host),package:info&&{
    arch:info.arch,size:info.size,sha256:info.sha256,binary:info.binary,source:info.source,
  }});
  const payload=zip.zipSync({
    '__main__.py':zip.strToU8(main.default),
    'lan.py':zip.strToU8(lan.default),
    'setup.json':zip.strToU8(config),
    ...(checked?{'public.json':zip.strToU8(JSON.stringify(checked.profile))}:{}),
    ...(pack?{'agent.tar.gz':new Uint8Array(pack.data)}:{}),
  },{level:0});
  const bytes=Uint8Array.from(payload);
  const digest=await hash(bytes.buffer);
  const name='arena-'+action+'-'+digest.slice(0,8);
  if(input.format==='nuc'){
    const filename=name+'.pyz';
    return {filename,blob:new Blob([bytes],{type:'application/octet-stream'}),digest,
      command:'sudo python3 -I '+filename+' --session "$SSH_CONNECTION"'};
  }
  const {default:launcher}=await import('../../../../services/arena-agent/enroll.sh?raw');
  const source=launcher.replaceAll('@USER@',user).replaceAll('@HOST@',host).replaceAll('@ORIGIN@',origin)
    .replaceAll('@DIGEST@',digest).replace('@PAYLOAD@',base64(bytes));
  const script=new TextEncoder().encode(source);
  return {filename:name+'.sh',blob:new Blob([script],{type:'application/octet-stream'}),
    digest:await hash(script.buffer),command:'bash '+name+'.sh'};
}

export const downloadSetup=Effect.fn('Vehicle.downloadSetup')(function*(input:SetupInput,file?:File){
  yield* attempt(()=>safeSetup(input));
  const save=yield* SaveDestination;
  const pack=input.action==='install'?yield* receivePackage(input.arch,file):undefined;
  const {filename,blob,command,digest}=yield* fromPromise(()=>buildSetup(input,pack));
  yield* save.save(blob,filename);
  return {filename,command,digest};
});
