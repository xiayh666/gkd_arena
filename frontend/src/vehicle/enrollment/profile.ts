import {defaultAgentPort,parseAgentAddress} from '../registry';

// A portable, public record. Credentials, device identity and access grants
// stay outside this format, even if a caller passes an extended object.
export type AccessProfile = {
  readonly schema:1;
  readonly host:string;
  readonly port:typeof defaultAgentPort;
  readonly root:string;
  readonly certificate:string;
};
export type VerifiedAccess = {profile:AccessProfile; fingerprint:string; expires:number; authority:string};
export const fileLimit=16*1024;
export const requestLimit=4096;

export function lanIP(text:string):string|undefined {
  const input=text.trim().toLowerCase();
  if(/^\d{1,3}(?:\.\d{1,3}){3}$/.test(input)){
    const [first,second]=input.split('.').map(Number);
    if((first===10 || (first===172 && second>=16 && second<=31) ||
      (first===192 && second===168) || (first===100 && second>=64 && second<=127)) &&
      parseAgentAddress(input)?.host===input)return input;
  }
  const raw=input.startsWith('[')&&input.endsWith(']')?input.slice(1,-1):input;
  if(/^f[cd][0-9a-f]{2}:[0-9a-f:]+$/.test(raw)){
    const host=parseAgentAddress(raw)?.host;
    if(host?.startsWith('['))return host.slice(1,-1);
  }
}

export const accessFile=(host:string)=>host.replaceAll(':','-')+'.arena-nuc.json';

export function publicProfile({host,root,certificate}:Pick<AccessProfile,'host'|'root'|'certificate'>):AccessProfile{
  return {schema:1,host,port:defaultAgentPort,root,certificate};
}

export function parseProfile(text:string):AccessProfile{
  const failure=Error('请选择 Arena 导出的 .arena-nuc.json 接入文件。请勿使用密钥或设备配置。');
  if(!text||text.length>fileLimit||text.includes('PRIVATE KEY'))throw failure;
  let data;
  try{data=JSON.parse(text);}catch{throw failure;}
  if(!data||typeof data!=='object'||Array.isArray(data)||data.schema!==1||data.port!==defaultAgentPort||
    Object.keys(data).length!==5||text.match(/"\s*:/g)?.length!==5||
    typeof data.host!=='string'||!data.host||lanIP(data.host)!==data.host||
    typeof data.root!=='string'||typeof data.certificate!=='string')throw failure;
  return publicProfile(data);
}

const prefix='sudo python3 -I arena-lan.py ';
export function requestCommand(host:string){
  const ip=lanIP(host);
  return ip?prefix+'request '+ip:undefined;
}
export function activationCommand(mode:'install'|'renew',access:VerifiedAccess,user:string,client:string){
  const ip=lanIP(access.profile.host);
  const fingerprint=access.fingerprint.replaceAll(':','');
  if(!ip||!/^[A-F0-9]{64}$/.test(fingerprint))return;
  const command=prefix+mode+' '+accessFile(ip)+' --fingerprint '+fingerprint;
  if(mode==='renew')return command;
  const source=lanIP(client);
  if(source&&source!==ip&&/^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$/.test(user)&&user!=='root')
    return command+' --user '+user+' --client '+source;
}
export function clientCommand(mode:'allow'|'revoke',client:string){
  const source=lanIP(client);
  if(source)return prefix+mode+' '+source;
}
