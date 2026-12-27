import * as Effect from 'effect/Effect';
import {transaction as transact} from '../core/indexeddb';
import type {StoragePort} from '../core/storage';
import {fromPromise} from '../core/tasks';
import type {VerifiedAccess} from './enrollment/profile';

// NUC records belong to an operator's browser. No URL, user or credential
// travels through the project API. Bindings refer to opaque device IDs.
export type Nuc={id:string;name:string;host:string;port:number;user:string;revision:string;
  access?:Pick<VerifiedAccess,'profile'|'expires'>};
export type AgentAddress=Pick<Nuc,'host'|'port'>;
export const defaultAgentPort=17904;
const sessionPath='/v1/session';
type Row={scope:string;device:Nuc;password:string};
const table='devices';

// Let the browser canonicalize IPv6, but never silently rewrite abbreviated,
// octal or hexadecimal IPv4 addresses into a different destination.
function hostName(host:string):string|undefined {
  if(!host||host.length>253)return;
  try{
    if(host.includes(':')){
      const address=host.startsWith('[')?host:'['+host+']';
      if(!/^\[[0-9a-f:.]+\]$/i.test(address))return;
      return new URL('https://'+address).hostname;
    }
    if(!host.split('.').every(label=>/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))return;
    const normalized=new URL('https://'+host).hostname;
    if(normalized===host.toLowerCase())return normalized;
  }catch{return;}
}
export function validHost(host:string) {
  return !!hostName(host);
}
export function validOperator(user:string){
  return /^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$/.test(user)&&user!=='root';
}
const validPort=(port:number)=>Number.isInteger(port)&&port>=1&&port<=65535;

/** A plain host uses the selected Agent port. A pasted secure URL with no
 * explicit port means 443. IPv6 must be bracketed to supply a port. */
export function parseAgentAddress(text:string,port=defaultAgentPort):AgentAddress|undefined{
  const input=text.trim();
  if(!input||input.length>300)return;
  const secure=/^(?:https|wss):\/\//i.exec(input);
  const authority=secure?input.slice(secure[0].length).replace(/\/(?:v1\/session)?$/,''):input;
  const pair=/^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(authority);
  if(!pair&&secure)return;
  const host=hostName(pair?.[1]??authority);
  const number=pair?.[2]?Number(pair[2]):secure?443:port;
  if(host&&validPort(number))return {host,port:number};
}
export function agentEndpoint({host,port}:AgentAddress){
  const hostname=hostName(host);
  if(!hostname||!validPort(port))throw Error('请核对 Agent 地址和端口。');
  return 'wss://'+hostname+':'+port+sessionPath;
}
export function validateDevice(d:Nuc){
  if(!d.name.trim()||d.name.length>64)return '请填写设备名称';
  if(!validHost(d.host))return '请输入 IP 或主机名，不含协议、路径和端口';
  if(!validPort(d.port))return 'Agent 端口范围为 1 到 65535';
  if(!validOperator(d.user))return '请填写 Agent 允许的普通 SSH 用户名';
  return '';
}
export function agentURL(device:Nuc){
  const error=validateDevice(device);
  if(error)throw Error(error);
  return agentEndpoint(device);
}
export function deviceIdentity(scope:string,d:Nuc) {
  return JSON.stringify([scope,d.id,d.user,agentURL(d)]);
}
export function sameAuthority(a:Nuc,b:Nuc){
  return a.access?.profile.root.trim()===b.access?.profile.root.trim();
}
export function accountScope(owner?:number){return owner===undefined?'local':'account-'+owner;}
function database(){
  return new Promise<IDBDatabase>((resolve,reject)=>{
    let blocked = false;
    const req=indexedDB.open('arena-vehicle',1);
    req.onupgradeneeded=()=>{
      const store=req.result.createObjectStore(table,{keyPath:['scope','device.id']});
      store.createIndex('by-owner','scope');
    };
    req.onsuccess=()=>{if (blocked) req.result.close(); else resolve(req.result);};
    req.onerror=()=>reject(Error('浏览器未允许保存设备'));
    req.onblocked=()=>{blocked=true;reject(Error('请关闭其他 Arena 窗口后重试'));};
  });
}
function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  return Effect.acquireUseRelease(
    fromPromise(database),
    db => transact(db, table, mode, action, () => Error('设备保存失败，请检查浏览器存储空间')),
    db => Effect.sync(() => db.close()),
  );
}

// Read and mutate under one IndexedDB write lock. Another tab may have
// changed this record between opening the dialog and confirming its action.
function change(scope: string, id: string, previous: Nuc | undefined, write: (store: IDBObjectStore) => void) {
  return Effect.suspend(() => {
    let stale = false;
    const mutation = transaction<Row | undefined>('readwrite', store => {
      const check = store.get([scope, id]);
      check.onsuccess = () => {
        const row: Row | undefined = check.result;
        if (previous ? !row || row.device.revision !== previous.revision : !!row) {
          stale = true;
          store.transaction.abort();
        } else write(store);
      };
      return check;
    });
    return Effect.asVoid(Effect.mapError(mutation, reason => stale ? Error('设备已更改，请重新选择。') : reason));
  });
}

// Passwords are intentionally local plaintext, never part of a project,
// shared account record, asset manifest or exported CAN trace.
export function credential(scope: string, device: Nuc) {
  return Effect.gen(function*() {
    const row = yield* transaction<Row | undefined>('readonly', store => store.get([scope,device.id]));
    if (!row || row.device.revision !== device.revision ||
        deviceIdentity(scope, row.device) !== deviceIdentity(scope, device) || !sameAuthority(row.device, device))
      return yield* Effect.fail(Error('设备已更改，请重新选择。'));
    if (!row.password) return yield* Effect.fail(Error('请在 NUC 设置中填写 SSH 密码。'));
    return row.password;
  });
}

export function saveDevice(scope: string, d: Nuc, password: string, old?: Nuc) {
  return Effect.gen(function*() {
    const error = validateDevice(d);
    if (error) return yield* Effect.fail(Error(error));
    if (d.access && agentEndpoint(d.access.profile) !== agentEndpoint(d))
      return yield* Effect.fail(Error('接入证书与 NUC 地址不匹配，请重新选择接入文件。'));
    const unchanged = old && deviceIdentity(scope, old) === deviceIdentity(scope, d) && sameAuthority(old,d);
    const secret = password || (old && unchanged ? yield* credential(scope, old) : '');
    if (!secret) return yield* Effect.fail(Error('请输入 SSH 密码'));
    if (new TextEncoder().encode(secret).length > 1024) return yield* Effect.fail(Error('SSH 密码过长'));
    const device = {...d, revision:crypto.randomUUID()};
    const row: Row = {scope, device, password:secret};
    yield* change(scope, device.id, old, store => store.put(row));
    return device;
  });
}

export function removeDevice(scope: string, device: Nuc) {
  return change(scope, device.id, device, store => store.delete([scope,device.id]));
}

export const listDevices = (scope: string) =>
  Effect.map(transaction<Row[]>('readonly', store => store.index('by-owner').getAll(scope)),
    rows => rows.map(row => row.device).filter(device => !validateDevice(device))
      .sort((a, b) => a.name.localeCompare(b.name)));

// A mount belongs to a shared robot definition, never a scene or project.
export const mountKey=(scope:string,robot:string)=>'arena.robot.nuc.v1.'+JSON.stringify([scope,robot]);
export function mountDevice(storage:StoragePort,scope:string,robot:string,device:string){
  const key=mountKey(scope,robot);
  if(device)storage.setItem(key,device);
  else storage.removeItem(key);
}
