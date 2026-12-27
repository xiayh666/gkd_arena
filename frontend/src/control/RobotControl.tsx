import type {SimResponse} from '../simulation/runtime';
import {armJoints as armNames} from '../robots/robot-definition';
import type {Definition} from '../api';
import ArmTeaching from '../teaching/ArmTeaching';
import type {TeachingRun} from '../teaching/motion';
import {initialOperator, openOperator} from './operator';
import {useScoped} from '../ui/useScoped';
import {controlValues} from './robot-control-input';
import {memo,useCallback,useEffect,useLayoutEffect,useRef,useState,type ReactNode,type RefObject} from 'react';
import {Box,Button,Stack,Typography,ToggleButton,ToggleButtonGroup,Tooltip} from '@mui/material';
import {Radio,LockOpen,Unplug,ArrowUp,ArrowDown,ArrowLeft,ArrowRight,Magnet} from 'lucide-react';
const keyMap:Record<string,string>={KeyW:'w',KeyS:'s',KeyA:'a',KeyD:'d',KeyQ:'ArrowLeft',KeyE:'ArrowRight',ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',ShiftLeft:'fast',ShiftRight:'fast',ControlLeft:'slow',ControlRight:'slow'};
const keyFor=(event:KeyboardEvent)=>keyMap[event.code]||({w:'w',s:'s',a:'a',d:'d',q:'ArrowLeft',e:'ArrowRight',ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',Shift:'fast',Control:'slow'} as Record<string,string>)[event.key.length===1?event.key.toLowerCase():event.key];
// A page is an explicit operator: no automatic claim, unlock, reconnect or rearm.
type Props={
 response?:SimResponse;
 robot:string; receiver:string; enabled:boolean; receiverLabel?:string;
 beforeClaim?:()=>Promise<void>; profile?:Definition['operator_profile'];
 yawEnabled?:boolean; pitchEnabled?:boolean; magnetsEnabled?:boolean; armJointNames?:string[];
 remoteVisible?:boolean; teachingVisible?:boolean;
 renderPanels?:(remote:ReactNode,teaching:ReactNode)=>ReactNode;
};
export default function RobotControl({
 robot,receiver,enabled,beforeClaim,receiverLabel,profile='chassis_gimbal',
 yawEnabled=true,pitchEnabled=true,magnetsEnabled=false,armJointNames,
 remoteVisible=true,teachingVisible=false,renderPanels,response,
}:Props){
 const [stateView, publish] = useState(initialOperator);
 const {connected, claiming, pressed, gesture, interrupted, magnetMask, magnetStatus} = stateView;
 const [scale, setScale] = useState(1);
 const toolAvailable=profile==='dual_arm'&&magnetsEnabled&&!yawEnabled&&!pitchEnabled&&armNames.every(name=>armJointNames?.includes(name));
 const [armAxis, setArmAxis] = useState(toolAvailable ? 8 : 0);
 const side=armAxis>=8?armAxis-8:Math.floor(armAxis/4);
 const teaching = useRef<TeachingRun | null>(null);
 const panel = useRef<HTMLDivElement>(null), teachPanel = useRef<HTMLDivElement>(null);
 const identity = [robot, receiver, enabled, profile, yawEnabled, toolAvailable, magnetsEnabled, response];
 const operator = useScoped(() => openOperator({
  robot, receiver, enabled, profile, yawEnabled, toolAvailable, magnetsEnabled, simulation:response,
  page:window, document, teaching, now:() => performance.now(), publish,
  focus: teach => (teach ? teachPanel : panel).current?.focus({preventScroll:true}),
 }), identity);
 useLayoutEffect(() => { operator.current?.inputs(scale, armAxis); }, [operator, scale, armAxis]);
 useLayoutEffect(() => { operator.current?.selectSurface(teachingVisible); }, [operator, teachingVisible, remoteVisible]);
 const selectArm = (value: number | null) => {
  if (value === null) return;
  operator.current?.selectArm(value);
  setArmAxis(value);
 };
 const press = useCallback((key: string, down: boolean, source: string) => {
  operator.current?.press(key, down, source);
 }, [operator]);
 const stop = useCallback(() => operator.current?.stop(), [operator]);
 useEffect(()=>{
  const editable=(target:EventTarget|null)=>target instanceof HTMLElement&&!!target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"]');
  const armKey=(event:KeyboardEvent)=>{
   if(profile==='dual_arm'){
    if(event.code==='KeyZ')return 'arm-negative';
    if(event.code==='KeyX')return 'arm-positive';
    if((operator.current?.axis() ?? 0)>=8){
     if(event.code==='KeyI')return 'reach';
     if(event.code==='KeyK')return 'retract';
    }
   }
   return keyFor(event);
  };
  const navigationKey=(event:KeyboardEvent)=>event.target instanceof Element && (
   !!event.target.closest('[role="dialog"],[role="alertdialog"]') ||
   (event.key.startsWith('Arrow') && !!event.target.closest('[role="tablist"],[role="tab"]'))
  );
  const down=(event:KeyboardEvent)=>{
   if(navigationKey(event))return;
   if(event.key==='Escape' && operator.current?.active()){
    event.preventDefault();stop();return;
   }
   if(!operator.current?.connected())return;
   if(operator.current.inTeaching()){
    if(event.code==='Space' && !editable(event.target)){event.preventDefault();operator.current.brake(true);}
    return;
   }
   if(editable(event.target))return;if(event.metaKey||event.altKey)return;
   if(event.target instanceof Element&&event.target.closest('[role="menu"],[role="listbox"]'))return;
   if(event.target instanceof Element&&event.target.closest('button,[role="button"],[role="tab"]')&&['Enter',' '].includes(event.key))return;
   const key=armKey(event);if(key||event.code==='Space'||event.key===' '){event.preventDefault();event.stopPropagation();}
   if(event.code==='Space'||event.key===' '){operator.current.brake(true);return;}
   if(key&&(!yawEnabled&&(operator.current?.axis() ?? 0)<8&&['ArrowLeft','ArrowRight'].includes(key)))return;
   if(key)press(key,true,'keyboard:'+(event.code||event.key));
  };
  const up=(event:KeyboardEvent)=>{
   if(!operator.current?.connected())return;
   // A key held before focus moved must still be released, without swallowing
   // the dialog's Space activation or a tab list's keyboard navigation.
   const space=event.code==='Space'||event.key===' ';
   const key=armKey(event);
   if(!space&&!key)return;
   if(!navigationKey(event)){event.preventDefault();event.stopPropagation();}
   if(space)operator.current.brake(false);
   else if(key)press(key,false,'keyboard:'+(event.code||event.key));
  };
  const focus=(event:FocusEvent)=>{if(operator.current?.active()&&editable(event.target)&&!teachPanel.current?.contains(event.target as Node))stop();};
  window.addEventListener('keydown',down,true);window.addEventListener('keyup',up,true);document.addEventListener('focusin',focus);
  return()=>{window.removeEventListener('keydown',down,true);window.removeEventListener('keyup',up,true);document.removeEventListener('focusin',focus);};
 },[stop,profile,yawEnabled,operator,press]);
 const ready=connected&&gesture==='sent';
 const requestUnlock=()=>operator.current?.requestUnlock(beforeClaim);
 const surface=(teach:boolean)=>({
  tabIndex:0,
  onPointerDownCapture:()=>operator.current?.selectSurface(teach),
  onFocusCapture:()=>operator.current?.selectSurface(teach),
  onKeyDown:(event:React.KeyboardEvent)=>{
   if(event.key==='Enter'&&event.currentTarget===event.target&&!event.repeat&&!event.altKey&&!event.metaKey&&!event.ctrlKey){
    event.preventDefault();requestUnlock();
   }
  },
 });
 const output=controlValues(pressed,scale);if(!yawEnabled)output[0]=0;
 const keyButton=(key:string,label:string,cap:string,Icon:typeof ArrowUp,column:number,row:number)=><ControlKey key={key} action={key} label={label} cap={cap} Icon={Icon} column={column} row={row} connected={ready} active={pressed.includes(key)} panel={panel} press={press}/>;
 const magnets=magnetsEnabled&&<Stack direction="row" spacing={1} className="magnet-controls" sx={{minWidth:0}} aria-label="头部电磁吸附">
    {['left','right'].map((side,index)=>{const bit=1<<index,status=magnetStatus[`arm_${side}_magnet`];const title=`${index?'右':'左'}电磁铁 · ${!status?'状态未就绪':status.attached?'已吸附':status.powered?(status.aligned?'接口已对齐':'通电，等待对齐'):'已断电'}`;return <Tooltip key={side} title={title}><span style={{flex:1}}><Button fullWidth aria-label={`${index?'右':'左'}电磁铁`} aria-pressed={!!(magnetMask&bit)} size="small" sx={{gap:.5,px:.5,py:.75}} variant={magnetMask&bit?'contained':'outlined'} disabled={!ready} onClick={()=>operator.current?.toggleMagnet(bit)}><Magnet size={16}/><Box sx={{fontSize:12,whiteSpace:'nowrap'}}>{index?'右':'左'}磁铁 · {!status?'离线':status.attached?'吸附':status.powered?'通电':'断电'}</Box></Button></span></Tooltip>;})}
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
    if(value!==null){setScale(value);operator.current?.focus();}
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
     run={teaching} gain={scale} controls={remoteVisible?null:controls} unlockUntil={()=>operator.current?.unlockUntil()??Infinity}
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
