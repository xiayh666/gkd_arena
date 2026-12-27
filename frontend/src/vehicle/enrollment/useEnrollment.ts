import {useState} from 'react';
import type * as Effect from 'effect/Effect';
import type {Application} from '../../core/application';
import {useAppCommand} from '../../ui/useCommand';
import type {AccessProfile,VerifiedAccess} from './profile';
import {copyText,downloadAccess,downloadTool,readAccess,savedAccess,signAccess} from './workflow';

export type Page='connect'|'sign'|'clients';
type Source='file'|'saved'|'issued';
type Selection={access:VerifiedAccess;source:Source;confirmed:boolean};

export function useEnrollment(app:Application<never>){
  const {submit,busy,cancel}=useAppCommand(app);
  const [page,setPage]=useState<Page>('connect');
  const [selection,select]=useState<Selection>();
  const [notice,notify]=useState('');
  const [error,fail]=useState('');
  const [hash,setHash]=useState('');
  const clear=()=>{
    cancel();
    fail('');
    notify('');
  };
  function run<A>(task:Effect.Effect<A,Error>,success:(value:A)=>void){
    if(busy)return;
    fail('');
    notify('');
    void submit(task,{success,failure:e=>fail(e.message)});
  }
  function load(task:Effect.Effect<VerifiedAccess,Error>,source:Source){
    select(undefined);
    run(task,access=>select({access,source,confirmed:source==='saved'}));
  }
  const download=(kind:'profile'|'root')=>{
    if(!selection||(!selection.confirmed&&(kind==='root'||selection.source!=='issued')))return;
    run(downloadAccess(selection.access,kind),name=>notify('已交给浏览器下载 '+name));
  };
  return {
    page,busy,notice,error,hash,selection,clear,
    go:(next:Page)=>{clear();setPage(next);},
    reset:()=>{clear();select(undefined);},
    confirm:(confirmed:boolean)=>{clear();select(existing=>existing&&{...existing,confirmed});},
    file:(file:File)=>load(readAccess(file),'file'),
    saved:(profile:AccessProfile)=>load(savedAccess(profile),'saved'),
    issue:(ip:string,csr:string)=>load(signAccess(ip,csr),'issued'),
    download,
    tool:()=>run(downloadTool(),sha=>{setHash(sha);notify('已交给浏览器下载 arena-lan.py');}),
    copy:(text:string,name:string)=>run(copyText(text),()=>notify('已复制'+name)),
  };
}
export type Enrollment=ReturnType<typeof useEnrollment>;
