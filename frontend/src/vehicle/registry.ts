import {useCallback,useEffect,useState} from 'react';
import {useAccount} from '../accounts/account';

// NUC records belong to an operator's browser. No URL, user or credential
// travels through the project API. Bindings refer to opaque device IDs.
export type Nuc={id:string;name:string;host:string;port:number;user:string;revision:string};
type Row={scope:string;device:Nuc;password:string};
const table='devices';
const updates=new EventTarget();

export function validHost(host:string) {
  if(!host||host.length>253||host.trim()!==host||/[^\w.:\-[\]]/.test(host))return false;
  try{
    const url=new URL('https://'+host);
    return url.hostname.toLowerCase()===host.toLowerCase()&&!url.port&&
      (host.startsWith('[')||host.split('.').every(label=>/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)));
  }catch{return false;}
}
export function validateDevice(d:Nuc){
  if(!d.name.trim()||d.name.length>64)return '请填写设备名称';
  if(!validHost(d.host))return '请输入 IP 或主机名，不含协议、路径和端口';
  if(!Number.isInteger(d.port)||d.port<1||d.port>65535)return 'Agent 端口范围为 1 到 65535';
  if(!/^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$/.test(d.user)||d.user==='root')return '请填写 Agent 允许的普通 SSH 用户名';
  return '';
}
export function agentURL(device:Nuc){
  const error=validateDevice(device);
  if(error)throw Error(error);
  return 'wss://'+device.host+':'+device.port+'/v1/session';
}
export function deviceIdentity(scope:string,d:Nuc) {
  return JSON.stringify([scope,d.id,d.user,agentURL(d)]);
}
export function accountScope(owner?:number){return owner===undefined?'local':'account-'+owner;}
function database(){
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open('arena-vehicle',1);
    req.onupgradeneeded=()=>{
      const store=req.result.createObjectStore(table,{keyPath:['scope','device.id']});
      store.createIndex('by-owner','scope');
    };
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(Error('浏览器未允许保存设备'));
    req.onblocked=()=>reject(Error('请关闭其他 Arena 窗口后重试'));
  });
}
async function transaction<T>(mode:IDBTransactionMode,action:(store:IDBObjectStore)=>IDBRequest<T>){
  const db=await database();
  try{
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction(table,mode);
      const req=action(tx.objectStore(table));
      tx.oncomplete=()=>resolve(req.result);
      tx.onabort=()=>reject(Error('设备保存失败，请检查浏览器存储空间'));
    });
  }finally{db.close();}
}

// Passwords are intentionally local plaintext, never part of a project,
// shared account record, asset manifest or exported CAN trace.
export async function loginPassword(scope:string,d:Nuc){
  const row=await transaction<Row|undefined>('readonly',store=>store.get([scope,d.id]));
  if(!row||row.device.revision!==d.revision||deviceIdentity(scope,row.device)!==deviceIdentity(scope,d))
    throw Error('设备已更改，请重新选择。');
  if(!row.password)throw Error('请在 NUC 设置中填写 SSH 密码。');
  return row.password;
}

export async function saveDevice(scope:string,d:Nuc,password:string,old?:Nuc) {
  const error=validateDevice(d);
  if(error)throw Error(error);
  const unchanged=old&&deviceIdentity(scope,old)===deviceIdentity(scope,d);
  const secret=password||(unchanged?await loginPassword(scope,old):'');
  if(!secret)throw Error('请输入 SSH 密码');
  if(new TextEncoder().encode(secret).length>1024)throw Error('SSH 密码过长');
  const device={...d,revision:crypto.randomUUID()};
  const row:Row={scope,device,password:secret};
  await transaction('readwrite',store=>store.put(row));
  updates.dispatchEvent(new Event('change'));
  return device;
}

export async function removeDevice(scope:string,d:Nuc){
  await transaction('readwrite',store=>store.delete([scope,d.id]));
  updates.dispatchEvent(new Event('change'));
}
export function useDevices(enabled=true){
  const account=useAccount();
  const scope=accountScope(account?.user.id);
  const [result,setResult]=useState<{scope:string;devices:Nuc[];error?:string}>();
  const load=useCallback(()=>{
    let stale=false;
    void transaction<Row[]>('readonly',store=>store.index('by-owner').getAll(scope))
      .then(rows=>{
        if(!stale)setResult({scope,devices:rows.map(r=>r.device).filter(d=>!validateDevice(d)).sort((a,b)=>a.name.localeCompare(b.name))});
      }).catch(()=>{if(!stale)setResult({scope,devices:[],error:'无法读取本机设备，请允许浏览器使用 IndexedDB。'});});
    return ()=>{stale=true;};
  },[scope]);
  useEffect(()=>{
    if(!enabled)return;
    let dispose=load();
    const reload=()=>{dispose();dispose=load();};
    updates.addEventListener('change',reload);
    window.addEventListener('focus',reload);
    window.addEventListener('storage',reload);
    return ()=>{dispose();updates.removeEventListener('change',reload);window.removeEventListener('focus',reload);window.removeEventListener('storage',reload);};
  },[enabled,load]);
  return {scope,devices:result?.scope===scope?result.devices:[],loading:result?.scope!==scope,error:result?.error};
}

// A mount belongs to a shared robot definition, never a scene or project.
export const mountKey=(scope:string,robot:string)=>'arena.robot.nuc.v1.'+JSON.stringify([scope,robot]);
export function mountedId(scope:string,robot:string){
  try{return localStorage.getItem(mountKey(scope,robot))??'';}catch{return '';}
}
export function mountDevice(scope:string,robot:string,device:string){
  const key=mountKey(scope,robot);
  if(device)localStorage.setItem(key,device);
  else localStorage.removeItem(key);
  updates.dispatchEvent(new Event('change'));
}
