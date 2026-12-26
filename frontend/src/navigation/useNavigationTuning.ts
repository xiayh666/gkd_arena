import type {SimResponse} from '../simulation/runtime';
import {workspaceResponse} from '../downloads/workspace';
import {useEffect,useRef,useState} from 'react';
import {useNotifications} from '../ui/notifications';
import type {NavigationResult} from './navigation-view';
import {activeNavigationStates,mppiDefaults,parseTuning,tuningDraft,type MppiConfig,type MppiDraft,type MppiKey} from './navigation-tuning';
const sameConfig=(a:MppiConfig,b:MppiConfig)=>Object.keys(mppiDefaults).every(key=>a[key as MppiKey]===b[key as MppiKey]);

export function useNavigationTuning(robot:string,value:NavigationResult|null,storageKey:string,transport:SimResponse=workspaceResponse){
 const notify=useNotifications(),plan=value?.available?value.snapshot?.planning:null;
 const [draft,setDraft]=useState<MppiDraft>(()=>tuningDraft(mppiDefaults));
 const [state,setState]=useState('下次导航使用'),[busy,setBusy]=useState(false);
 const edited=useRef(false),hasSaved=useRef(false),revision=useRef<{id:string;revision:number}|null>(null),inflight=useRef(false);
 const savedConfig=useRef<MppiConfig|null>(null);
 const pending=useRef<{draft:MppiDraft;session:string}|null>(null);
 const lastAccepted=useRef<{id:string;revision:number;config:MppiConfig}|null>(null);
 const debounce=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const context=storageKey+':'+robot;
 const session=context+':'+value?.runtime_generation+':'+value?.snapshot?.source_epoch+':'+value?.snapshot?.resets;
 const token= session+':'+(plan?.mission_id??'');
 const identity=useRef(token);identity.current=token;
 useEffect(()=>{pending.current=null;setState(plan?.config&&!edited.current?'已生效':edited.current?'编辑中':'下次导航使用');},[token]);
 useEffect(()=>{
  edited.current=false;hasSaved.current=false;savedConfig.current=null;revision.current=null;pending.current=null;lastAccepted.current=null;
  let config=mppiDefaults;
  try{const stored=JSON.parse(window.localStorage.getItem('arena.navigation.tuning.'+context)||'null');if(stored){const parsed=parseTuning(tuningDraft({...mppiDefaults,...stored}));if(!Object.keys(parsed.errors).length){config=parsed.config;hasSaved.current=true;}}}catch{}
  if(hasSaved.current)savedConfig.current=config;
  setDraft(tuningDraft(config));setState('下次导航使用');
 },[context]);
 useEffect(()=>{
  if(plan?.config&&!edited.current){
   const profile=plan.config;
   if(!activeNavigationStates.has(plan.state)){
    if(plan.sampling==='sac_mecanum_pretrained')setDraft(current=>tuningDraft({...parseTuning(current).config,max_speed:profile.max_speed,acceleration:profile.acceleration,radius:profile.radius,tolerance:profile.tolerance}));
    else if(!hasSaved.current)setDraft(current=>tuningDraft(plan.sampling==='mppi_database_profile'?{...mppiDefaults,...profile}:{...parseTuning(current).config,max_speed:profile.max_speed,acceleration:profile.acceleration,radius:profile.radius,tolerance:profile.tolerance}));
    setState('下次导航使用');
   }else if(savedConfig.current&&!sameConfig(profile,savedConfig.current)){setState('运行参数已更新');}
   else{setDraft(tuningDraft({...mppiDefaults,...profile}));setState('已生效');}
  }
  if(plan?.mission_id&&(revision.current?.id!==plan.mission_id||!edited.current))revision.current={id:plan.mission_id,revision:plan.config_revision??0};
 },[plan?.mission_id,plan?.config_revision,plan?.config]);
 const {config,errors}=parseTuning(draft);
 function change(key:MppiKey,text:string){
  edited.current=true;const next={...draft,[key]:text};setDraft(next);
  const parsed=parseTuning(next);
  if(!Object.keys(parsed.errors).length){
   try{window.localStorage.setItem('arena.navigation.tuning.'+context,JSON.stringify(parsed.config));hasSaved.current=true;savedConfig.current=parsed.config;}
   catch{setState('保存失败');notify('浏览器无法保存导航参数','error');return;}
  }
  setState('编辑中');
 }
 function markStarted(reply:{id:string;config_revision?:number}){revision.current={id:reply.id,revision:reply.config_revision??0};setState('等待规划器确认');}
 async function commit(nextDraft=draft){
  clearTimeout(debounce.current);
  const parsed=parseTuning(nextDraft);if(Object.keys(parsed.errors).length){setState('参数有误');return;}
  try{window.localStorage.setItem('arena.navigation.tuning.'+context,JSON.stringify(parsed.config));hasSaved.current=true;savedConfig.current=parsed.config;}catch{setState('保存失败');notify('浏览器无法保存导航参数','error');return;}
  const snapshot=value?.available?value.snapshot:null;
  const running=plan&&activeNavigationStates.has(plan.state)&&plan.mission_id;
  if(!running){setState('下次导航使用');return;}
  if(!snapshot?.generation||!value?.runtime_generation)return;
  if(inflight.current){pending.current={draft:nextDraft,session:token};return;}
  if(plan?.config&&sameConfig(plan.config,parsed.config)){setState('已生效');return;}
  const accepted=lastAccepted.current;
  if(accepted&&accepted.id===plan.mission_id&&(plan.config_revision??0)<accepted.revision&&sameConfig(accepted.config,parsed.config)){setState('等待规划器确认');return;}
  const requestToken=token,id=plan.mission_id!,controller=new AbortController(),deadline=setTimeout(()=>controller.abort(),5000);
  inflight.current=true;setBusy(true);setState('应用中');
  try{
   const response=await transport('/api/v1/robots/'+encodeURIComponent(robot)+'/navigation/mission',{method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,body:JSON.stringify({runtime_generation:value.runtime_generation,generation:snapshot.generation,source_epoch:snapshot.source_epoch??0,resets:snapshot.resets??0,enabled:true,expected_mission_id:id,expected_config_revision:revision.current?.id===id?revision.current.revision:plan.config_revision??0,route:plan.route,config:parsed.config})});
   const reply=await response.json();if(!response.ok)throw Error(reply.message||'参数更新失败');
   if(identity.current!==requestToken)return;
   revision.current={id:reply.id,revision:reply.config_revision};lastAccepted.current={id:reply.id,revision:reply.config_revision,config:parsed.config};setState('等待规划器确认');
  }catch(error){if(identity.current===requestToken){setState('应用失败');notify(error instanceof Error?error.message:'参数更新失败','error');}}
  finally{clearTimeout(deadline);inflight.current=false;setBusy(false);const queued=pending.current;pending.current=null;if(queued&&identity.current===requestToken&&queued.session===requestToken)void commit(queued.draft);}
 }
 useEffect(()=>{
  const ack=revision.current;
  if(state==='等待规划器确认'&&ack&&plan?.config&&plan.mission_id===ack.id&&plan.config_revision===ack.revision&&sameConfig(plan.config,config))setState('已生效');
  else if(state==='已生效'&&edited.current&&plan?.config&&!sameConfig(plan.config,config))setState('运行参数已更新');
 },[plan?.config_revision,plan?.config,state,config]);
 useEffect(()=>{
  if(edited.current&&state==='编辑中'&&!Object.keys(errors).length)debounce.current=setTimeout(()=>void commit(draft),500);
  return()=>clearTimeout(debounce.current);
 },[draft,token]);
 function readRunning(){if(!plan?.config||!plan.mission_id)return;try{window.localStorage.setItem('arena.navigation.tuning.'+context,JSON.stringify(plan.config));hasSaved.current=true;savedConfig.current=plan.config;}catch{setState('保存失败');notify('浏览器无法保存导航参数','error');return;}edited.current=false;revision.current={id:plan.mission_id,revision:plan.config_revision??0};setDraft(tuningDraft(plan.config));setState('已生效');}
 function reset(){const next=tuningDraft(mppiDefaults);edited.current=true;setDraft(next);void commit(next);}
 return {draft,config,errors,change,commit,reset,readRunning,state,busy,markStarted};
}
