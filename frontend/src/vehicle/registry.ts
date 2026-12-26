import * as Effect from 'effect/Effect';
import {transaction as transact} from '../core/indexeddb';
import {listen} from '../core/lifetime';
import {fromPromise, run} from '../core/tasks';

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

// Passwords are intentionally local plaintext, never part of a project,
// shared account record, asset manifest or exported CAN trace.
function credential(scope: string, device: Nuc) {
  return Effect.gen(function*() {
    const row = yield* transaction<Row | undefined>('readonly', store => store.get([scope,device.id]));
    if (!row || row.device.revision !== device.revision ||
        deviceIdentity(scope, row.device) !== deviceIdentity(scope, device))
      return yield* Effect.fail(Error('设备已更改，请重新选择。'));
    if (!row.password) return yield* Effect.fail(Error('请在 NUC 设置中填写 SSH 密码。'));
    return row.password;
  });
}

export function loginPassword(scope: string, device: Nuc) {
  return run(credential(scope, device));
}

export function saveDevice(scope: string, d: Nuc, password: string, old?: Nuc) {
  return Effect.gen(function*() {
    const error = validateDevice(d);
    if (error) return yield* Effect.fail(Error(error));
    const unchanged = old && deviceIdentity(scope, old) === deviceIdentity(scope, d);
    const secret = password || (old && unchanged ? yield* credential(scope, old) : '');
    if (!secret) return yield* Effect.fail(Error('请输入 SSH 密码'));
    if (new TextEncoder().encode(secret).length > 1024) return yield* Effect.fail(Error('SSH 密码过长'));
    const device = {...d, revision:crypto.randomUUID()};
    const row: Row = {scope, device, password:secret};
    yield* transaction('readwrite', store => store.put(row));
    updates.dispatchEvent(new Event('change'));
    return device;
  });
}

export function removeDevice(scope: string, device: Nuc) {
  return Effect.map(transaction('readwrite', store => store.delete([scope,device.id])), () => {
    updates.dispatchEvent(new Event('change'));
  });
}

export const listDevices = (scope: string) =>
  Effect.map(transaction<Row[]>('readonly', store => store.index('by-owner').getAll(scope)),
    rows => rows.map(row => row.device).filter(device => !validateDevice(device))
      .sort((a, b) => a.name.localeCompare(b.name)));

export const watchDevices = (events: EventTarget, reload: () => void) => Effect.gen(function*() {
  yield* listen(updates, 'change', reload);
  yield* listen(events, 'focus', reload);
  yield* listen(events, 'storage', reload);
});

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
