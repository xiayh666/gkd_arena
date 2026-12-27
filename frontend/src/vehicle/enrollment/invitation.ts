import * as Effect from 'effect/Effect';
import {attempt} from '../../core/tasks';
import {lanIP,publicProfile,type VerifiedAccess} from './profile';
import {savedAccess} from './workflow';

export const joinPrefix='#nuc-v1=';
export const joinRoute='/devices?type=nuc';
export const linkLimit=5000;
const invalid=()=>Error('接入链接不完整，请重新复制，或选择 .arena-nuc.json 文件。');

export function validOrigin(origin:string){
  try{
    const url=new URL(origin);
    return url.origin===origin&&/^[a-z0-9.\[\]:-]+$/.test(url.host)&&url.port!=='0'&&
      (url.protocol==='https:'||(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)));
  }catch{return false;}
}
// Only the fragment contains the public identity. It never enters an HTTP
// request and the workspace replaces the URL as soon as it has consumed it.
function pack(pem:string){
  const m=/^-----BEGIN CERTIFICATE-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END CERTIFICATE-----$/.exec(pem.trim());
  if(!m)throw invalid();
  return m[1].replace(/[\r\n=]/g,'').replaceAll('+','-').replaceAll('/','_');
}
function unpack(encoded:string){
  if(!/^[0-9a-zA-Z_-]{64,2300}$/.test(encoded)||encoded.length%4===1)throw invalid();
  const body=encoded.replaceAll('-','+').replaceAll('_','/')+'='.repeat((4-encoded.length%4)%4);
  return '-----BEGIN CERTIFICATE-----\n'+body.match(/.{1,64}/g)!.join('\n')+'\n-----END CERTIFICATE-----\n';
}
export function joinLink(origin:string,{profile}:VerifiedAccess){
  const {host,root,certificate}=profile;
  if(!validOrigin(origin)||!host||lanIP(host)!==host)throw invalid();
  return origin+joinRoute+joinPrefix+host+'~'+pack(root)+'~'+pack(certificate);
}
export function extractInvitation(value:string){
  const text=value.trim();
  if(text.length>linkLimit)throw invalid();
  if(text.startsWith(joinPrefix))return text;
  let url:URL;
  try{url=new URL(text);}catch{throw invalid();}
  if(!validOrigin(url.origin)||text!==url.origin+joinRoute+url.hash||!url.hash.startsWith(joinPrefix))throw invalid();
  // Never follow the pasted URL, even when it was made on another site.
  return url.hash;
}

export function invitationProfile(text:string){
  const [host,root,leaf,...extra]=extractInvitation(text).slice(joinPrefix.length).split('~');
  if(!host||lanIP(host)!==host||!root||!leaf||extra.length)throw invalid();
  return publicProfile({host,root:unpack(root),certificate:unpack(leaf)});
}

export const readInvitation=Effect.fn('Vehicle.readInvitation')(function*(text:string){
  const profile=yield* attempt(()=>invitationProfile(text));
  return yield* savedAccess(profile);
});
