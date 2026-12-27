import * as Effect from 'effect/Effect';
import {browserDownload} from '../../core/browserDownload';
import {attempt,fromPromise} from '../../core/tasks';
import {accessFile,fileLimit,publicProfile,type AccessProfile,type VerifiedAccess} from './profile';

const certificates = fromPromise(()=>import('./certificates')).pipe(
  Effect.mapError(()=>Error('无法加载证书工具，请刷新网页或使用离线接入页。')),
);
export const readAccess=Effect.fn('Vehicle.readAccess')(function*(file:File){
  if(!file.size||file.size>fileLimit)return yield* Effect.fail(Error('请选择不超过 16 KiB 的 Arena 接入文件。'));
  const text=yield* fromPromise(()=>file.text()).pipe(Effect.mapError(()=>Error('读取失败，请重新选择接入文件。')));
  const library=yield* certificates;
  return yield* fromPromise(()=>library.inspectAccess(text));
});

export const savedAccess=Effect.fn('Vehicle.savedAccess')(function*(profile:AccessProfile){
  const library=yield* certificates;
  return yield* fromPromise(()=>library.inspectAccess(JSON.stringify(profile)));
});

export const signAccess=Effect.fn('Vehicle.signAccess')(function*(host:string,request:string){
  const library=yield* certificates;
  return yield* fromPromise(()=>library.issueAccess(host,request));
});

export const downloadAccess=Effect.fn('Vehicle.downloadAccess')(function*(access:VerifiedAccess,kind:'profile'|'root'){
  // Re-check expiration and the certificate chain even after a long-open dialog.
  const {profile,fingerprint}=yield* savedAccess(access.profile);
  if(fingerprint!==access.fingerprint)return yield* Effect.fail(Error('证书已改变，请重新核对指纹。'));
  const file=accessFile(profile.host);
  return kind==='root'
    ? yield* browserDownload(new Blob([profile.root],{type:'application/octet-stream'}),file.replace('.json','-root.crt'))
    : yield* browserDownload(new Blob([JSON.stringify(publicProfile(profile),null,2)+'\n'],{type:'application/json'}),file);
});

export const downloadTool=Effect.fn('Vehicle.downloadLanTool')(function*(){
  const {default:source}=yield* fromPromise(()=>import('../../../../services/arena-agent/lan.py?raw')).pipe(
    Effect.mapError(()=>Error('车端工具未能加载，请刷新网页后重试。')),
  );
  const bytes=new TextEncoder().encode(source);
  const digest=yield* fromPromise(()=>crypto.subtle.digest('SHA-256',bytes));
  yield* browserDownload(new Blob([bytes],{type:'application/octet-stream'}),'arena-lan.py');
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
});

export const copyText=(text:string)=>Effect.flatMap(attempt(()=>navigator.clipboard),clipboard=>
  fromPromise(()=>clipboard.writeText(text))).pipe(
    Effect.mapError(()=>Error('浏览器未允许复制，请选中文字后手动复制。')),
  );
