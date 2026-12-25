import type {Definition} from './api';
import ArmTeaching,{teachingFrame,type TeachingRun} from './ArmTeaching';
import {controlValues} from './robot-control-input';
import {memo,useCallback,useEffect,useRef,useState,type RefObject} from 'react';
import {Box,Button,Chip,Stack,Typography,ToggleButton,ToggleButtonGroup,Tooltip} from '@mui/material';
import {Gamepad2,LockOpen,Unplug,ArrowUp,ArrowDown,ArrowLeft,ArrowRight,Magnet} from 'lucide-react';
import {useNotifications} from './notifications';
const neutral=()=>[0,0,0,0,0,2,2,0,0,0,0,0,0];
const keyMap:Record<string,string>={KeyW:'w',KeyS:'s',KeyA:'a',KeyD:'d',KeyQ:'ArrowLeft',KeyE:'ArrowRight',ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',ShiftLeft:'fast',ShiftRight:'fast',ControlLeft:'slow',ControlRight:'slow'};
const keyFor=(event:KeyboardEvent)=>keyMap[event.code]||({w:'w',s:'s',a:'a',d:'d',q:'ArrowLeft',e:'ArrowRight',ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',Shift:'fast',Control:'slow'} as Record<string,string>)[event.key.length===1?event.key.toLowerCase():event.key];
const timedOut=(error:unknown)=>error instanceof Error&&(error.name==='TimeoutError'||/timeout|timed out|超时|lease expired or revoked/i.test(error.message));
type Session={lease:string;sequence:number;timer:number;armStart:number;armEnd:number};
// A page is an explicit operator: no automatic claim, unlock, reconnect or rearm.
export default function RobotControl({robot,receiver,enabled,unavailableReason,realTeaching=false,profile='chassis_gimbal',yawEnabled=true,pitchEnabled=true,magnetsEnabled=false,armJointNames}:{robot:string;receiver:string;enabled:boolean;unavailableReason?:string;realTeaching?:boolean;profile?:Definition['operator_profile'];yawEnabled?:boolean;pitchEnabled?:boolean;magnetsEnabled?:boolean;armJointNames?:string[]}){
 const notify=useNotifications(),[connected,setConnected]=useState(false),[claiming,setClaiming]=useState(false),[pressed,setPressed]=useState<string[]>([]),[scale,setScale]=useState(1);
 const [interrupted,setInterrupted]=useState(false);
 const [magnetMask,setMagnetMask]=useState(0),magnetRef=useRef(0);
 const setMagnets=(value:number)=>{magnetRef.current=value;setMagnetMask(value);panel.current?.focus();};
 const [magnetStatus,setMagnetStatus]=useState<Record<string,{powered:boolean;aligned:boolean;attached:boolean}>>({});
 useEffect(()=>{if(!magnetsEnabled||!enabled){setMagnetStatus({});return;}let active=true;const sample=async()=>{try{const r=await fetch(`/api/v1/robots/${encodeURIComponent(robot)}/electromagnets`);if(r.ok&&active)setMagnetStatus(await r.json());}catch{}};void sample();const timer=window.setInterval(()=>void sample(),250);return()=>{active=false;clearInterval(timer);};},[magnetsEnabled,enabled,robot]);
 const scaleRef=useRef(scale);scaleRef.current=scale;
 const yawEnabledRef=useRef(yawEnabled);yawEnabledRef.current=yawEnabled;
 const armNames=['arm_left_base','arm_left_shoulder','arm_left_elbow','arm_left_wrist','arm_right_base','arm_right_shoulder','arm_right_elbow','arm_right_wrist'];
 const toolAvailable=profile==='dual_arm'&&magnetsEnabled&&!yawEnabled&&!pitchEnabled&&armNames.every(name=>armJointNames?.includes(name));
 const [armAxis,setArmAxis]=useState(toolAvailable?8:0),armAxisRef=useRef(0);armAxisRef.current=armAxis>=8&&!toolAvailable?0:armAxis;
 const side=armAxis>=8?armAxis-8:Math.floor(armAxis/4);
 const teaching=useRef<TeachingRun|null>(null);
 const [open,setOpen]=useState(false);
 const activeTeach=useRef(false);activeTeach.current=open;
 const selectArm=(value:number|null)=>{
  if(value===null)return;
  teaching.current=null;sources.current.clear();held.current.clear();setPressed([]);setArmAxis(value);panel.current?.focus();
 };
 const sources=useRef(new Map<string,string>());
 const session=useRef<Session|null>(null),held=useRef(new Set<string>()),epoch=useRef(0),alive=useRef(true),panel=useRef<HTMLDivElement>(null);
 const endpoint='/api/v1/robots/'+encodeURIComponent(robot)+'/remotes/'+encodeURIComponent(receiver);
 const send=useCallback(async(body:object)=>{
  const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),keepalive:true,signal:AbortSignal.timeout(1000)});
  const result=await response.json();if(!response.ok)throw Error(result.message||'遥控输入被拒绝');return result as {lease?:string};
 },[endpoint]);
 const stop=useCallback(()=>{
  teaching.current=null;magnetRef.current=0;if(alive.current)setMagnetMask(0);
  epoch.current++;sources.current.clear();held.current.clear();if(alive.current)setPressed([]);const current=session.current;session.current=null;
  if(current){clearTimeout(current.timer);void send({action:'release',lease:current.lease}).catch(()=>{});}
  if(alive.current){setConnected(false);setClaiming(false);}
 },[send]);
 useEffect(()=>{alive.current=true;const hidden=()=>{if(document.hidden)stop();};
  window.addEventListener('blur',stop);window.addEventListener('pagehide',stop);document.addEventListener('visibilitychange',hidden);
  return()=>{alive.current=false;stop();window.removeEventListener('blur',stop);window.removeEventListener('pagehide',stop);document.removeEventListener('visibilitychange',hidden);};
 },[stop]);
 useEffect(()=>{if(!enabled)stop();},[enabled,stop]);
 async function connect(){
  if(!enabled||claiming||session.current)return;const currentEpoch=++epoch.current;setInterrupted(false);setClaiming(true);
  try{
   const reply=await send({action:'claim'});if(!reply.lease)throw Error('未获得操控租约');
   if(epoch.current!==currentEpoch||!alive.current){void send({action:'release',lease:reply.lease}).catch(()=>{});return;}
   const current:Session={lease:reply.lease,sequence:0,timer:0,armStart:0,armEnd:0};session.current=current;setConnected(true);setClaiming(false);panel.current?.focus();
   // Keep publishing fresh samples when one HTTP response is slow. No queue:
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
     await send({action:'send',lease:current.lease,sequence,values});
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
   };current.timer=window.setTimeout(()=>void tick(),0);
  }catch(e){if(epoch.current===currentEpoch&&alive.current){setClaiming(false);if(timedOut(e))setInterrupted(true);else notify(e instanceof Error?e.message:'接管失败','error');}}
 }
 function unlock(){teaching.current=null;magnetRef.current=0;setMagnetMask(0);const current=session.current;if(!current)return;sources.current.clear();held.current.clear();setPressed(current=>current.length?[]:current);panel.current?.focus();current.armStart=performance.now()+200;current.armEnd=current.armStart+300;if(profile!=='dual_arm')notify('正在发送解锁手势，请等待云台初始化。','info');}
 const press=useCallback((key:string,down:boolean,source=key)=>{
  if(!session.current)return;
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
   if(!session.current)return;
   if(activeTeach.current){
    if(event.key==='Escape'||event.code==='Space'){event.preventDefault();teaching.current=null;if(event.key==='Escape')stop();}
    return;
   }
   if(editable(event.target))return;if(event.metaKey||event.altKey)return;
   const key=armKey(event);if(key||['Space','Escape','Enter'].includes(event.code)||[' ','Escape','Enter'].includes(event.key)){event.preventDefault();event.stopPropagation();}
   if(event.key==='Escape'){stop();return;}
   if(event.code==='Space'||event.key===' '){sources.current.clear();teaching.current=null;sources.current.set('Space','brake');held.current=new Set(['brake']);setPressed(['brake']);return;}
   if(event.key==='Enter'){if(!event.repeat)unlock();return;}
   if(key&&(!yawEnabled&&armAxisRef.current<8&&['ArrowLeft','ArrowRight'].includes(key)))return;
   if(key)press(key,true,'keyboard:'+(event.code||event.key));
  };
  const up=(event:KeyboardEvent)=>{if(!session.current)return;if(event.code==='Space'||event.key===' '){event.preventDefault();event.stopPropagation();sources.current.clear();held.current.clear();setPressed([]);return;}const key=armKey(event);if(key){event.preventDefault();event.stopPropagation();press(key,false,'keyboard:'+(event.code||event.key));}};
  const focus=(event:FocusEvent)=>{if(session.current&&!activeTeach.current&&editable(event.target))stop();};
  window.addEventListener('keydown',down,true);window.addEventListener('keyup',up,true);document.addEventListener('focusin',focus);
  return()=>{window.removeEventListener('keydown',down,true);window.removeEventListener('keyup',up,true);document.removeEventListener('focusin',focus);};
 },[stop,profile,yawEnabled]);
 const output=controlValues(pressed,scale);if(!yawEnabled)output[0]=0;
 const gain=pressed.includes('slow')?.2:pressed.includes('fast')?1:scale;
 const keyButton=(key:string,label:string,cap:string,Icon:typeof ArrowUp,column:number,row:number)=><ControlKey key={key} action={key} label={label} cap={cap} Icon={Icon} column={column} row={row} connected={connected} active={pressed.includes(key)} panel={panel} press={press}/>;
 const controls=<Stack direction="row" sx={{flexWrap:'wrap',gap:1}}>
    {(!toolAvailable||!connected)&&<Button variant="outlined" size="small" disabled={!enabled||claiming||connected} onClick={()=>void connect()}>接管输入</Button>}
    {(!toolAvailable||connected)&&<Tooltip title={toolAvailable?'Enter · 解锁机械臂和底盘':'Enter · 发送现有电控解锁手势，等待云台初始化'} arrow><span><Button size="small" variant="contained" disableElevation startIcon={<LockOpen size={16}/>} disabled={!connected} onClick={unlock} aria-label="发送解锁手势">{toolAvailable?'解锁':'发送解锁手势'}</Button></span></Tooltip>}
    {(!toolAvailable||connected)&&<Button size="small" color="error" startIcon={<Unplug size={16}/>} disabled={!connected&&!claiming} onClick={stop}>释放操控</Button>}
   </Stack>;
 return <Box ref={panel} tabIndex={0} aria-label={robot+' 仿真操控'}
  sx={{p:toolAvailable?1.25:2,border:1,borderColor:connected?'primary.main':'divider',borderRadius:'8px',bgcolor:'background.paper',outline:'none','&:focus-visible':{outline:'2px solid',outlineColor:'primary.main'}}}>
  <Stack spacing={toolAvailable?1.25:2}>
   <Stack direction="row" spacing={1} sx={{alignItems:'center',flexWrap:'wrap',gap:.5}}>
    <Gamepad2 size={20}/><Typography variant="subtitle2" sx={{flex:1}}>遥控器</Typography>
    <Chip size="small" label={connected?'输入已接管':'未接管'} color={connected?'primary':'default'}/>
   </Stack>
   {!open&&controls}
   {enabled&&interrupted&&<Typography role="status" variant="body2" color="text.secondary">操控已暂停，请重新接管并解锁。</Typography>}
   {!enabled&&unavailableReason&&<Typography role="status" variant="body2" color="warning.main">{unavailableReason}</Typography>}
   <Stack direction="row" sx={{alignItems:'center',gap:1,flexWrap:'wrap'}}>
    <Typography variant="caption" color="text.secondary">操控幅度</Typography>
    <ToggleButtonGroup size="small" exclusive value={scale} aria-label="遥控幅度" onChange={(_,value)=>{if(value!==null){setScale(value);panel.current?.focus();}}}>
     {[1,.5,.2].map(value=><ToggleButton key={value} value={value} sx={{px:toolAvailable?1:1.5,py:.5,fontSize:12}}>{value*100}%</ToggleButton>)}
    </ToggleButtonGroup>
    {!toolAvailable&&<Typography variant="caption" sx={{fontWeight:600,color:'primary.main'}}>{pressed.includes('brake')?'归中保持':Math.round(gain*100)+'% 输出'}</Typography>}
   </Stack>
   {realTeaching&&profile==='dual_arm'&&<Button component="a" variant="outlined" href="http://127.0.0.1:17902" target="_blank" rel="noopener noreferrer">真车末端示教</Button>}
   {toolAvailable&&<>
    <Button variant="outlined" fullWidth startIcon={<Gamepad2 size={18}/>} onClick={()=>{selectArm(8+side);setOpen(true);}}>末端示教</Button>
    {open&&<ArmTeaching robot={robot} enabled={enabled} connected={connected} side={side} choose={s=>selectArm(8+s)}
      run={teaching} gain={scale} controls={controls} unlockUntil={()=>session.current?.armEnd??Infinity}
      close={()=>{teaching.current=null;setOpen(false);}}/>}
   </>}
   {profile==='dual_arm'&&!toolAvailable&&<Box>
    <ToggleButtonGroup size="small" fullWidth exclusive value={armAxis} aria-label="机械臂关节" onChange={(_,value)=>selectArm(value)} sx={{display:'flex',flexWrap:'wrap'}}>
     {['左基座','左肩','左肘','左腕','右基座','右肩','右肘','右腕'].map((name,i)=>armJointNames&&!armJointNames.includes(armNames[i])?null:<ToggleButton key={name} value={i}>{name}</ToggleButton>)}
    </ToggleButtonGroup>
    <Box sx={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:1,mt:1}}>{keyButton('arm-negative','关节负向','Z',ArrowLeft,1,1)}{keyButton('arm-positive','关节正向','X',ArrowRight,2,1)}</Box>
   </Box>}
   {magnetsEnabled&&<Stack direction="row" spacing={1} aria-label="头部电磁吸附">
    {['left','right'].map((side,index)=>{const bit=1<<index,status=magnetStatus[`arm_${side}_magnet`];const title=`${index?'右':'左'}电磁铁 · ${!status?'状态未就绪':status.attached?'已吸附':status.powered?(status.aligned?'接口已对齐':'通电，等待对齐'):'已断电'}`;return <Tooltip key={side} title={title}><span style={{flex:1}}><Button fullWidth aria-label={`${index?'右':'左'}电磁铁`} aria-pressed={!!(magnetMask&bit)} variant={magnetMask&bit?'contained':'outlined'} disabled={!connected} onClick={()=>setMagnets(magnetRef.current^bit)}><Magnet size={16}/><Box sx={{ml:.5,fontSize:12}}>{index?'右':'左'}磁铁 · {!status?'离线':status.attached?'吸附':status.powered?'通电':'断电'}</Box></Button></span></Tooltip>;})}
   </Stack>}
   <Box sx={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(200px,1fr))',gap:3}}>
    <Box><Typography variant="subtitle2" sx={{mb:1}}>底盘</Typography><Box sx={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:.75}}>
      {keyButton('w','前进','W',ArrowUp,2,1)}{keyButton('a','左移','A',ArrowLeft,1,2)}{keyButton('s','后退','S',ArrowDown,2,2)}{keyButton('d','右移','D',ArrowRight,3,2)}
    </Box></Box>
    {(pitchEnabled||yawEnabled)&&<Box><Typography variant="subtitle2" sx={{mb:1}}>云台</Typography><Box sx={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:.75}}>
      {pitchEnabled&&keyButton('ArrowUp','抬头','↑',ArrowUp,2,1)}{yawEnabled&&keyButton('ArrowLeft','云台左转','Q / ←',ArrowLeft,1,2)}{pitchEnabled&&keyButton('ArrowDown','低头','↓',ArrowDown,2,2)}{yawEnabled&&keyButton('ArrowRight','云台右转','E / →',ArrowRight,3,2)}
    </Box></Box>}
   </Box>
   {!toolAvailable&&<Box aria-label="遥控输出" sx={{display:'grid',gridTemplateColumns:'repeat(4,minmax(0,1fr))',gap:1,borderTop:1,borderColor:'divider',pt:1.5}}>
    {(['转向','俯仰','前后','横移'] as const).map((name,index)=>(index===0&&!yawEnabled)||(index===1&&!pitchEnabled)?null:<Box key={name}><Typography variant="caption" color="text.secondary">{name}</Typography><Typography variant="body2" sx={{fontVariantNumeric:'tabular-nums',fontWeight:600}}>{Math.round(output[index]/660*100)}%</Typography></Box>)}
   </Box>}
   <Typography variant="caption" color="text.secondary">Enter 解锁 · Shift 全速 · Ctrl 微调 · 空格归中 · Esc 释放。松键归中，输入框或窗口失焦时释放操控。</Typography>
  </Stack>
 </Box>;
}

const ControlKey=memo(function ControlKey({action:key,label,cap,Icon,column,row,connected,active,panel,press}:{action:string;label:string;cap:string;Icon:typeof ArrowUp;column:number;row:number;connected:boolean;active:boolean;panel:RefObject<HTMLDivElement>;press:(key:string,down:boolean,source:string)=>void}){return <Tooltip key={key} title={label+' · '+cap} arrow><span style={{gridColumn:column,gridRow:row,display:'flex'}}><Button
   aria-label={label} aria-pressed={active} variant={active?'contained':'outlined'} disabled={!connected} disableElevation
   onPointerDown={event=>{event.preventDefault();panel.current?.focus();event.currentTarget.setPointerCapture(event.pointerId);press(key,true,'pointer:'+event.pointerId);}}
   onPointerUp={event=>press(key,false,'pointer:'+event.pointerId)} onPointerCancel={event=>press(key,false,'pointer:'+event.pointerId)} onLostPointerCapture={event=>press(key,false,'pointer:'+event.pointerId)}
   sx={{flex:1,minWidth:0,minHeight:56,p:.75,borderRadius:'8px',display:'flex',flexDirection:'column',gap:.25,textTransform:'none',borderColor:active?'primary.main':'divider'}}>
    <Stack direction="row" spacing={.5} sx={{alignItems:'center'}}><Icon size={16}/><Box component="kbd" sx={{fontFamily:'inherit',fontSize:14,fontWeight:700}}>{cap}</Box></Stack>
    <Typography component="span" sx={{fontSize:11,lineHeight:1.4}}>{label}</Typography>
   </Button></span></Tooltip>;});
