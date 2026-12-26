import * as Effect from 'effect/Effect';
import {remoteLease} from './lease';
import {observe} from '../core/tasks';
import {lifetime, listen} from '../core/lifetime';
import {sample} from '../core/sampling';
import {workspaceResponse} from '../downloads/workspace';
import {armJoints as armNames} from '../robots/robot-definition';
import type {Definition} from '../api';
import ArmTeaching,{teachingFrame,type TeachingRun} from '../teaching/ArmTeaching';
import {controlValues} from './robot-control-input';
import {memo,useCallback,useEffect,useLayoutEffect,useRef,useState,type ReactNode,type RefObject} from 'react';
import {Box,Button,Stack,Typography,ToggleButton,ToggleButtonGroup,Tooltip} from '@mui/material';
import {Radio,LockOpen,Unplug,ArrowUp,ArrowDown,ArrowLeft,ArrowRight,Magnet} from 'lucide-react';
import {useNotifications} from '../ui/notifications';
const neutral=()=>[0,0,0,0,0,2,2,0,0,0,0,0,0];
const keyMap:Record<string,string>={KeyW:'w',KeyS:'s',KeyA:'a',KeyD:'d',KeyQ:'ArrowLeft',KeyE:'ArrowRight',ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',ShiftLeft:'fast',ShiftRight:'fast',ControlLeft:'slow',ControlRight:'slow'};
const keyFor=(event:KeyboardEvent)=>keyMap[event.code]||({w:'w',s:'s',a:'a',d:'d',q:'ArrowLeft',e:'ArrowRight',ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',Shift:'fast',Control:'slow'} as Record<string,string>)[event.key.length===1?event.key.toLowerCase():event.key];
const timedOut=(error:unknown)=>error instanceof Error&&(error.name==='TimeoutError'||/timeout|timed out|超时|lease expired or revoked/i.test(error.message));
type Session={lease:string;sequence:number;timer:number;armStart:number;armEnd:number;initializing?:boolean};
// A page is an explicit operator: no automatic claim, unlock, reconnect or rearm.
type Props={
 response?:typeof workspaceResponse;
 robot:string; receiver:string; enabled:boolean; receiverLabel?:string;
 beforeClaim?:()=>Promise<void>; profile?:Definition['operator_profile'];
 yawEnabled?:boolean; pitchEnabled?:boolean; magnetsEnabled?:boolean; armJointNames?:string[];
 remoteVisible?:boolean; teachingVisible?:boolean;
 renderPanels?:(remote:ReactNode,teaching:ReactNode)=>ReactNode;
};
export default function RobotControl({
 robot,receiver,enabled,beforeClaim,receiverLabel,profile='chassis_gimbal',
 yawEnabled=true,pitchEnabled=true,magnetsEnabled=false,armJointNames,
 remoteVisible=true,teachingVisible=false,renderPanels,response=workspaceResponse,
}:Props){
 const notify=useNotifications(),[connected,setConnected]=useState(false),[claiming,setClaiming]=useState(false),[pressed,setPressed]=useState<string[]>([]),[scale,setScale]=useState(1);
 const [gesture,setGesture]=useState<'idle'|'sending'|'centering'|'sent'>('idle');
 const [interrupted,setInterrupted]=useState(false);
 const [magnetMask,setMagnetMask]=useState(0),magnetRef=useRef(0);
 const setMagnets=(value:number)=>{magnetRef.current=value;setMagnetMask(value);focusPanel();};
 const [magnetStatus,setMagnetStatus]=useState<Record<string,{powered:boolean;aligned:boolean;attached:boolean}>>({});
 useEffect(() => {
  if (!magnetsEnabled || !enabled) { setMagnetStatus({}); return; }
  return sample<typeof magnetStatus>({
   interval: 250, timeout: 1500,
   async read(signal) {
    const reply = await response('/api/v1/robots/' + encodeURIComponent(robot) + '/electromagnets', {signal});
    if (!reply.ok) throw Error('电磁铁反馈不可用');
    return reply.json();
   },
   accept: setMagnetStatus,
   unavailable: () => setMagnetStatus({}),
  });
 }, [magnetsEnabled, enabled, robot, response]);
 const scaleRef=useRef(scale);scaleRef.current=scale;
 const yawEnabledRef=useRef(yawEnabled);yawEnabledRef.current=yawEnabled;
 const toolAvailable=profile==='dual_arm'&&magnetsEnabled&&!yawEnabled&&!pitchEnabled&&armNames.every(name=>armJointNames?.includes(name));
 const [armAxis,setArmAxis]=useState(toolAvailable?8:0),armAxisRef=useRef(0);armAxisRef.current=armAxis>=8&&!toolAvailable?0:armAxis;
 const side=armAxis>=8?armAxis-8:Math.floor(armAxis/4);
 const teaching=useRef<TeachingRun|null>(null);
 const teachPanel=useRef<HTMLDivElement>(null);
 const activeTeach=useRef(teachingVisible);
 const focusPanel=()=> (activeTeach.current ? teachPanel : panel).current?.focus({preventScroll:true});
 const selectArm=(value:number|null)=>{
  if(value===null)return;
  teaching.current=null;sources.current.clear();held.current.clear();setPressed([]);setArmAxis(value);focusPanel();
 };
 const sources=useRef(new Map<string,string>());
 const release = useRef<() => void>();
 const session=useRef<Session|null>(null),held=useRef(new Set<string>()),epoch=useRef(0),alive=useRef(true),panel=useRef<HTMLDivElement>(null);
 const endpoint='/api/v1/robots/'+encodeURIComponent(robot)+'/remotes/'+encodeURIComponent(receiver);
 const send=useCallback(async(body:object)=>{
  const reply=await response(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),keepalive:true,signal:AbortSignal.timeout(1000)});
  const result=await reply.json();if(!reply.ok)throw Error(result.message||'遥控输入被拒绝');return result as {lease?:string;armed?:boolean;initializing?:boolean};
 },[endpoint,response]);
 const stop=useCallback(()=>{
  teaching.current=null;magnetRef.current=0;if(alive.current)setMagnetMask(0);
  epoch.current++;sources.current.clear();held.current.clear();if(alive.current)setPressed([]);const current=session.current;session.current=null;
  if (current) clearTimeout(current.timer);
  release.current?.();
  release.current = undefined;
  if(alive.current){setConnected(false);setClaiming(false);setGesture('idle');}
 },[send]);
 // Moving between docks clears held keys and any active trajectory. Viewing
 // two surfaces for the same receiver never creates another control loop.
 function selectSurface(teach:boolean){
  if(activeTeach.current===teach)return;
  activeTeach.current=teach;
  teaching.current=null;
  sources.current.clear();
  held.current.clear();
  setPressed([]);
 }
 useLayoutEffect(()=>{selectSurface(teachingVisible);},[teachingVisible,remoteVisible]);
 useLayoutEffect(() => lifetime(Effect.gen(function*() {
  alive.current = true;
  yield* Effect.addFinalizer(() => Effect.sync(() => { alive.current = false; stop(); }));
  yield* listen(window, 'blur', stop);
  yield* listen(window, 'pagehide', stop);
  yield* listen(document, 'visibilitychange', () => { if (document.hidden) stop(); });
 })), [stop]);
 useLayoutEffect(()=>{if(!enabled)stop();},[enabled,stop]);
 function connect() {
  if (!enabled || claiming || session.current || release.current) return;
  const currentEpoch = ++epoch.current;
  setInterrupted(false);
  setClaiming(true);
  const sessionTask = Effect.scoped(Effect.gen(function*() {
   const lease = yield* remoteLease(send, beforeClaim);
   if (epoch.current !== currentEpoch || !alive.current) return;
   begin(lease);
   yield* Effect.never;
  }));
  release.current = observe(sessionTask, {
   success: () => {},
   failure(error) {
    if (epoch.current !== currentEpoch || !alive.current) return;
    release.current = undefined;
    setClaiming(false);
    if (timedOut(error)) setInterrupted(true);
    else notify(error.message || '接管失败', 'error');
   },
  });
 }
 function begin(lease: string) {
   const current: Session = {lease, sequence:0, timer:0, armStart:0, armEnd:0};
   session.current = current;
   setConnected(true);
   setClaiming(false);
   unlock();
   // Keep publishing fresh samples when one response is slow. No queue:
   // the receiver accepts only increasing sequence numbers for this lease.
   let inFlight=0,lastAck=performance.now();
   const interrupt=()=>{stop();setInterrupted(true);};
   const tick=async()=>{
    if(session.current!==current)return;
    const now=performance.now();
    if(now-lastAck>=300){interrupt();return;}
    current.timer=window.setTimeout(()=>void tick(),20);
    if(inFlight>=3)return;
    const values=now<current.armEnd?neutral():controlValues(held.current,scaleRef.current);
    if(now>=current.armStart&&now<current.armEnd){values[4]=-660;if(profile==='dual_arm')values[11]=1;}
    if(!yawEnabledRef.current)values[0]=0;
    if(profile==='dual_arm'&&now>=current.armEnd){
     const keys=held.current;
     const gain=keys.has('brake')?0:keys.has('slow')?.2:keys.has('fast')?1:scaleRef.current;
     const axis=(pos:string,neg:string)=>Math.round(660*gain*(Number(keys.has(pos))-Number(keys.has(neg))));
     values[12]=armAxisRef.current;
     values[4]=axis('arm-positive','arm-negative');
     if(values[12]>=8&&toolAvailable){
      values[0]=values[1]=values[4]=values[7]=0;
     }else if(values[12]>=8){
      values[0]=axis('reach','retract');
      values[1]=axis('ArrowUp','ArrowDown');
      values[7]=axis('ArrowLeft','ArrowRight');
     }
     if(activeTeach.current){
      values[0]=values[1]=values[2]=values[3]=values[4]=values[7]=0;
      const run=teaching.current;
      if(run&&(!run.pair||magnetRef.current===3)&&now-run.fresh<=240&&!keys.has('brake'))teachingFrame(run,now,values);
      else teaching.current=null;
     }
    }
    if(profile==='dual_arm')values[9]=magnetRef.current;
    const sequence=++current.sequence;
    inFlight++;
    try{
     const reply=await send({action:'send',lease:current.lease,sequence,values});
     if(session.current===current && current.armEnd && now>=current.armEnd){
      current.initializing=reply.initializing;
      if(reply.armed!==false)setGesture(reply.initializing?'centering':'sent');
      else if(now-current.armEnd>250){interrupt();return;}
     }
     lastAck=Math.max(lastAck,now);
    }catch(e){
     if(session.current!==current)return;
     const message=e instanceof Error?e.message:'';
     // A newer sample can reach the receiver first. Discard the older one.
     if(message==='remote sequence must increase'&&sequence<current.sequence)return;
     if(message==='runtime is busy'||(e instanceof Error&&e.name==='TimeoutError'))return;
     if(timedOut(e)){interrupt();return;}
     stop();notify(message||'遥控连接已断开','error');
    }finally{inFlight--;}
   };
   current.timer = window.setTimeout(() => void tick(), 0);
 }
 function unlock(){teaching.current=null;magnetRef.current=0;setMagnetMask(0);const current=session.current;if(!current)return;sources.current.clear();held.current.clear();setPressed(current=>current.length?[]:current);focusPanel();setGesture('sending');current.armStart=performance.now()+200;current.armEnd=current.armStart+300;}
 const press=useCallback((key:string,down:boolean,source=key)=>{
  if(!session.current || (down && (performance.now()<session.current.armEnd||session.current.initializing)))return;
  if(down){if(sources.current.get(source)===key)return;sources.current.set(source,key);}else sources.current.delete(source);
  held.current=new Set(sources.current.values());setPressed([...held.current]);
 },[]);
 useEffect(()=>{
  const editable=(target:EventTarget|null)=>target instanceof HTMLElement&&!!target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"]');
  const armKey=(event:KeyboardEvent)=>{
   if(profile==='dual_arm'){
    if(event.code==='KeyZ')return 'arm-negative';
    if(event.code==='KeyX')return 'arm-positive';
    if(armAxisRef.current>=8){
     if(event.code==='KeyI')return 'reach';
     if(event.code==='KeyK')return 'retract';
    }
   }
   return keyFor(event);
  };
  const down=(event:KeyboardEvent)=>{
   if(event.key==='Escape' && (session.current || claiming)){
    event.preventDefault();stop();return;
   }
   if(!session.current)return;
   if(activeTeach.current){
    if(event.code==='Space' && !editable(event.target)){event.preventDefault();teaching.current=null;}
    return;
   }
   if(editable(event.target))return;if(event.metaKey||event.altKey)return;
   if(event.target instanceof Element&&event.target.closest('[role="menu"],[role="listbox"],[role="dialog"]'))return;
   if(event.target instanceof Element&&event.target.closest('button,[role="button"],[role="tab"]')&&['Enter',' '].includes(event.key))return;
   const key=armKey(event);if(key||event.code==='Space'||event.key===' '){event.preventDefault();event.stopPropagation();}
   if(event.code==='Space'||event.key===' '){sources.current.clear();teaching.current=null;sources.current.set('Space','brake');held.current=new Set(['brake']);setPressed(['brake']);return;}
   if(key&&(!yawEnabled&&armAxisRef.current<8&&['ArrowLeft','ArrowRight'].includes(key)))return;
   if(key)press(key,true,'keyboard:'+(event.code||event.key));
  };
  const up=(event:KeyboardEvent)=>{if(!session.current)return;if(event.code==='Space'||event.key===' '){event.preventDefault();event.stopPropagation();sources.current.clear();held.current.clear();setPressed([]);return;}const key=armKey(event);if(key){event.preventDefault();event.stopPropagation();press(key,false,'keyboard:'+(event.code||event.key));}};
  const focus=(event:FocusEvent)=>{if((session.current||claiming)&&editable(event.target)&&!teachPanel.current?.contains(event.target as Node))stop();};
  window.addEventListener('keydown',down,true);window.addEventListener('keyup',up,true);document.addEventListener('focusin',focus);
  return()=>{window.removeEventListener('keydown',down,true);window.removeEventListener('keyup',up,true);document.removeEventListener('focusin',focus);};
 },[stop,profile,yawEnabled,claiming]);
 const ready=connected&&gesture==='sent';
 const requestUnlock=()=>{if(!enabled||claiming||gesture==='sending'||gesture==='centering')return;if(session.current)unlock();else void connect();};
 const surface=(teach:boolean)=>({
  tabIndex:0,
  onPointerDownCapture:()=>selectSurface(teach),
  onFocusCapture:()=>selectSurface(teach),
  onKeyDown:(event:React.KeyboardEvent)=>{
   if(event.key==='Enter'&&event.currentTarget===event.target&&!event.repeat&&!event.altKey&&!event.metaKey&&!event.ctrlKey){
    event.preventDefault();requestUnlock();
   }
  },
 });
 const output=controlValues(pressed,scale);if(!yawEnabled)output[0]=0;
 const keyButton=(key:string,label:string,cap:string,Icon:typeof ArrowUp,column:number,row:number)=><ControlKey key={key} action={key} label={label} cap={cap} Icon={Icon} column={column} row={row} connected={ready} active={pressed.includes(key)} panel={panel} press={press}/>;
 const magnets=magnetsEnabled&&<Stack direction="row" spacing={1} className="magnet-controls" sx={{minWidth:0}} aria-label="头部电磁吸附">
    {['left','right'].map((side,index)=>{const bit=1<<index,status=magnetStatus[`arm_${side}_magnet`];const title=`${index?'右':'左'}电磁铁 · ${!status?'状态未就绪':status.attached?'已吸附':status.powered?(status.aligned?'接口已对齐':'通电，等待对齐'):'已断电'}`;return <Tooltip key={side} title={title}><span style={{flex:1}}><Button fullWidth aria-label={`${index?'右':'左'}电磁铁`} aria-pressed={!!(magnetMask&bit)} size="small" sx={{gap:.5,px:.5,py:.75}} variant={magnetMask&bit?'contained':'outlined'} disabled={!ready} onClick={()=>setMagnets(magnetRef.current^bit)}><Magnet size={16}/><Box sx={{fontSize:12,whiteSpace:'nowrap'}}>{index?'右':'左'}磁铁 · {!status?'离线':status.attached?'吸附':status.powered?'通电':'断电'}</Box></Button></span></Tooltip>;})}
   </Stack>;
 const controls=<Stack direction="row" sx={{alignItems:'center',gap:.75,flexWrap:'wrap'}}>
   <Tooltip title="Enter · 申请操控并发送解锁手势" arrow><span>
    <Button variant="contained" size="small" disableElevation startIcon={<LockOpen size={15}/>}
      disabled={!enabled||claiming||gesture==='sending'||gesture==='centering'} onClick={requestUnlock} aria-label="发送解锁手势">
     {claiming?'连接中…':gesture==='sending'?'解锁中…':gesture==='centering'?'云台回中…':ready?'再次解锁':'解锁'}
    </Button>
   </span></Tooltip>
   {(connected||claiming)&&<Button size="small" color="error" aria-label="释放操控" startIcon={<Unplug size={15}/>} onClick={stop}>释放</Button>}
 </Stack>;
 const state=interrupted?'操控已暂停，请重新解锁。':claiming?'连接中':connected?'输入已接管':enabled?'待解锁':'未启用';
 const range=<Stack direction="row" sx={{alignItems:'center',justifyContent:'space-between',gap:.75,flexWrap:'wrap'}}>
   <Typography variant="body2">操控幅度</Typography>
   <ToggleButtonGroup size="small" exclusive value={scale} aria-label="遥控幅度" onChange={(_,value)=>{
    if(value!==null){setScale(value);focusPanel();}
   }}>
    {[.2,.5,1].map(value=><ToggleButton key={value} value={value} sx={{px:1.25,py:.5,fontSize:12}}>{value*100}%</ToggleButton>)}
   </ToggleButtonGroup>
 </Stack>;
 const remote=<Stack ref={panel} {...surface(false)} aria-label={robot+' 仿真操控'} className="remote-control" spacing={1.75}>
   <Stack direction="row" sx={{alignItems:'center',gap:1,flexWrap:'wrap'}}>
    <Radio size={18}/>
    <Stack sx={{minWidth:0,flex:'1 0 72px'}}>
     <Typography variant="subtitle2" sx={{overflowWrap:'anywhere'}}>{receiverLabel||receiver}</Typography>
     <Typography role="status" variant="caption" color={connected?'primary.main':'text.secondary'}>{state}</Typography>
    </Stack>
    {controls}
   </Stack>
   {range}
   {magnets}
   {profile==='dual_arm'&&!toolAvailable&&<Box>
    <ToggleButtonGroup size="small" fullWidth exclusive value={armAxis} aria-label="机械臂关节" onChange={(_,value)=>selectArm(value)} sx={{display:'flex',flexWrap:'wrap'}}>
     {['左基座','左肩','左肘','左腕','右基座','右肩','右肘','右腕'].map((name,i)=>armJointNames&&!armJointNames.includes(armNames[i])?null:<ToggleButton key={name} value={i}>{name}</ToggleButton>)}
    </ToggleButtonGroup>
    <Box sx={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:1,mt:1}}>{keyButton('arm-negative','关节负向','Z',ArrowLeft,1,1)}{keyButton('arm-positive','关节正向','X',ArrowRight,2,1)}</Box>
   </Box>}
   <Box sx={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(208px,100%),1fr))',gap:1.5}}>
    <Box><Typography variant="subtitle2" sx={{mb:1}}>底盘</Typography><Box sx={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:.75}}>
      {keyButton('w','前进','W',ArrowUp,2,1)}{keyButton('a','左移','A',ArrowLeft,1,2)}{keyButton('s','后退','S',ArrowDown,2,2)}{keyButton('d','右移','D',ArrowRight,3,2)}
    </Box></Box>
    {(pitchEnabled||yawEnabled)&&<Box><Typography variant="subtitle2" sx={{mb:1}}>云台</Typography><Box sx={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:.75}}>
      {pitchEnabled&&keyButton('ArrowUp','抬头','↑',ArrowUp,2,1)}{yawEnabled&&keyButton('ArrowLeft','云台左转','Q / ←',ArrowLeft,1,2)}{pitchEnabled&&keyButton('ArrowDown','低头','↓',ArrowDown,2,2)}{yawEnabled&&keyButton('ArrowRight','云台右转','E / →',ArrowRight,3,2)}
    </Box></Box>}
   </Box>
   <Box aria-label="遥控输出" sx={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:1.25}}>
    {(['转向','俯仰','前后','横移'] as const).map((name,index)=>{
     if((index===0&&!yawEnabled)||(index===1&&!pitchEnabled))return null;
     const value=ready?Math.round(output[index]/660*100):0;
     return <Box key={name}>
      <Stack direction="row" sx={{justifyContent:'space-between'}}>
       <Typography variant="caption" color="text.secondary">{name}</Typography>
       <Typography variant="caption" sx={{fontVariantNumeric:'tabular-nums'}}>{value}%</Typography>
      </Stack>
      <Box className="axis-track"><Box sx={{left:(50+Math.min(0,value/2))+'%',width:Math.abs(value/2)+'%'}}/></Box>
     </Box>;
    })}
   </Box>
   <Box className="remote-shortcuts">
    {[['Enter','解锁'],['Esc','释放'],['Shift','全速'],['Ctrl','微调'],['Space','归中']].map(([key,label])=>
     <span key={key}><kbd>{key}</kbd>{label}</span>)}
   </Box>
 </Stack>;
 const arm=teachingVisible && toolAvailable ? <Stack ref={teachPanel} {...surface(true)}
    className="teaching-control" aria-label={robot+' 示教操控'}>
   <ArmTeaching robot={robot} response={response} enabled={enabled} connected={ready} side={side} choose={s=>selectArm(8+s)}
     run={teaching} gain={scale} controls={remoteVisible?null:controls} unlockUntil={()=>session.current?.armEnd??Infinity}
     accessories={!remoteVisible&&<>{range}{magnets}</>}/>
 </Stack> : null;
 return renderPanels ? renderPanels(remote,arm) : arm ?? remote;
}

const ControlKey=memo(function ControlKey({action:key,label,cap,Icon,column,row,connected,active,panel,press}:{action:string;label:string;cap:string;Icon:typeof ArrowUp;column:number;row:number;connected:boolean;active:boolean;panel:RefObject<HTMLDivElement>;press:(key:string,down:boolean,source:string)=>void}){return <Tooltip key={key} title={label+' · '+cap} arrow><span style={{gridColumn:column,gridRow:row,display:'flex'}}><Button
   aria-label={label} aria-pressed={active} variant={active?'contained':'outlined'} disabled={!connected} disableElevation
   onPointerDown={event=>{event.preventDefault();panel.current?.focus({preventScroll:true});event.currentTarget.setPointerCapture(event.pointerId);press(key,true,'pointer:'+event.pointerId);}}
   onPointerUp={event=>press(key,false,'pointer:'+event.pointerId)} onPointerCancel={event=>press(key,false,'pointer:'+event.pointerId)} onLostPointerCapture={event=>press(key,false,'pointer:'+event.pointerId)}
   sx={{flex:1,minWidth:0,minHeight:58,p:.5,borderRadius:'8px',display:'flex',flexDirection:'column',gap:.25,textTransform:'none',borderColor:active?'primary.main':'divider',
    bgcolor:active?'primary.main':'#f6f3fa',boxShadow:active?'none':'0 2px 0 #e4dfeb',
    '&.Mui-disabled':{bgcolor:'#f8f6fb',color:'#827c8d',borderColor:'#ece8f2'}}}>
    <Stack direction="row" spacing={.5} sx={{alignItems:'center'}}><Icon size={16}/><Box component="kbd" sx={{fontFamily:'inherit',fontSize:14,fontWeight:700}}>{cap}</Box></Stack>
    <Typography component="span" sx={{fontSize:11,lineHeight:1.4}}>{label}</Typography>
   </Button></span></Tooltip>;});
