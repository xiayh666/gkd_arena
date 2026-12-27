import {realTeachingTitle} from './labels';
import * as Effect from 'effect/Effect';
import type {SimResponse} from '../simulation/runtime';
import {useScoped} from '../ui/useScoped';
import {benchPost, motionSettings} from './bench';
import {axes} from './feedback';
import {calibrationPreview, type TeachingRun} from './motion';
import {initialTeaching, openTeaching, teachingView} from './session';
import {headGoal,headPose,seat} from './heavy-head';
import {useId,useLayoutEffect,useRef,useState,type MutableRefObject,type ReactNode} from 'react';
import {Box,Button,Switch,Stack,Typography,Dialog,IconButton,ToggleButtonGroup,ToggleButton} from '@mui/material';
import {Crosshair,RotateCcw,Move3d,Rotate3d,Play,Square,X,ChevronDown,ChevronUp} from 'lucide-react';
import {Euler,Quaternion,Vector3} from 'three';
import {referenceAngle,fk,limits,rad,type Pose} from './arm-se3';
import {closure} from './paired-arm';
import {encoderBounds,encoderTargets} from './heavy-limits';
import ArmPoseScene from './ArmPoseScene';

export {teachingFrame, type TeachingRun} from './motion';
type Props={response?:SimResponse;real?:boolean;robot:string;enabled:boolean;connected:boolean;side:number;choose:(n:number)=>void;gain:number;
 run:MutableRefObject<TeachingRun|null>;controls:ReactNode;accessories?:ReactNode;close?:()=>void;unlockUntil:()=>number};
const labels=['X','Y','Z','Rx','Ry','Rz'];
const names=['基座','肩','肘','腕'];
const zero=[0,0,0,0];
function vector(pose:Pose){
 const a=new Euler().setFromQuaternion(pose.r,'ZYX');
 return [...pose.p.toArray().map(x=>x*1000),a.x/rad,a.y/rad,a.z/rad];
}
function pose(v:number[]):Pose{
 return {p:new Vector3(...v.slice(0,3)).multiplyScalar(.001),r:new Quaternion().setFromEuler(new Euler(v[3]*rad,v[4]*rad,v[5]*rad,'ZYX'))};
}
function NumberField({label,value,change,disabled,min,max}:{label:string;value:number;change:(x:number)=>void;disabled:boolean;min:number;max:number}){
 const [draft,setDraft]=useState<string|null>(null);
 return <Box component="input" type="number" aria-label={label} min={min} max={max} step=".1" disabled={disabled}
  value={draft??Number(value.toFixed(2))} onChange={e=>{const raw=e.target.value;setDraft(raw);if(raw!==''&&Number.isFinite(+raw)&&+raw>=min&&+raw<=max)change(+raw);}}
  onBlur={()=>setDraft(null)} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}
  sx={{width:'100%',minWidth:0,boxSizing:'border-box',border:1,borderColor:'divider',borderRadius:'6px',bgcolor:'background.paper',color:'text.primary',textAlign:'right',px:1,py:.8,font:'inherit',fontVariantNumeric:'tabular-nums','&:focus':{outline:2,outlineColor:'primary.main'}}}/>;
}
export default function ArmTeaching({response,real=false,robot,enabled,connected,side,choose,gain,run,controls,accessories,close,unlockUntil}:Props){
 const titleId=useId();
 const [state, publish] = useState(initialTeaching);
 const {sample, feedback, motion, simLimits, simVelocity, lock, pairPreview, plan, status, running, preview, busy, controlError} = state;
 const {q, actual, goal, pairedSolution, solution, error, reachable, locked} = teachingView(state, side, run);
 const [mode,setMode]=useState<'translate'|'rotate'>('translate');
 const [fine,setFine]=useState(false);
 const [alignment,setAlignment]=useState<{index:number;raw:number}|null>(null);
 const identity = [robot, enabled, run, real, response];
 const session = useScoped(() => {
  setAlignment(null);
  return openTeaching({
   robot, enabled, run, simulation:response, bench:real ? benchPost : undefined,
   now:() => performance.now(), publish,
  });
 }, identity);
 useLayoutEffect(() => {
  session.current?.inputs(side, gain, connected);
 }, [session, side, gain, connected]);
 const updateSim = (path: string, value: number) => session.current?.updateSim(path, value);
 const move = (goal: Pose) => session.current?.move(goal);
 const adjust = (index: number, value: number) => session.current?.adjust(index, value);
 const execute = () => session.current?.execute(!!alignment, unlockUntil);
 const disable = () => session.current?.disable();
 const stop = () => session.current?.stop();
 const control = (action: string) => session.current?.control(action);
 const [readings,setReadings]=useState(['','']);
 const referenceLabels=[['基座偏航'],['上臂仰角'],['上臂仰角','前臂倾角'],['前臂倾角','磁铁外法线倾角']];
 const fields=alignment?referenceLabels[alignment.index]:[];
 const measured=alignment&&fields.every((_,i)=>readings[i].trim()!==''&&Math.abs(Number(readings[i]))<=180)
  ?referenceAngle(alignment.index,Number(readings[0]),Number(readings[1])):null;
 const valid=alignment&&feedback&&measured!==null&&measured>=feedback.axes[alignment.index].min_rad-1e-8&&measured<=feedback.axes[alignment.index].max_rad+1e-8;
 const [saved,setSaved]=useState('');
 function saveAxis(reset:boolean){
  if(!alignment)return;
  if(!reset&&!valid)return;
  const {index,raw}=alignment;
  const axis=feedback!.axes[index];
  const angle=Math.max(axis.min_rad,Math.min(axis.max_rad,measured??0));
  session.current?.align?.(index, reset ? null : angle, raw, {
   success() {
    setSaved(names[index]+(reset?'已恢复默认':'已保存')+'，重启菜单 4 生效');
    setAlignment(null);
   },
   failure: () => setSaved('保存失败，请保持静止并重新选择轴'),
  });
 }
 const settings=real?motion:simLimits;
 const velocities=real?motion?.velocities:simVelocity;
 const calibration=motion?.calibration;
 const activeTrials = [
  ['波动抑制',calibration?.ripple],
  ['摩擦前馈',calibration?.friction],
  ['低速阻尼',calibration?.damping],
 ] as const;
 const trialSummary = activeTrials.flatMap(([label,axes])=>{
  const active=Object.entries(axes??{}).filter(([,v])=>v.enabled).map(([id])=>names[Number(id)-1]);
  return active.length?[active.join('、')+label]:[];
 });
 if(!calibration?.damping&&calibration?.wristDamping)trialSummary.push('腕低速阻尼');
 const phase=calibration?.phase;
 const returning=phase==='armed'||phase==='out';
 const phaseText:Record<string,string>={idle:'单程',armed:'下次执行后自动回位',out:'去程中 · 到位后自动返回',back:'回位中',hold:'回位结束 · 保持使能'};
 const aligned=q.map((v,i)=>alignment?.index===i&&valid&&measured!==null?measured:v);
 const values=vector(goal),current=vector(actual);
 const head=lock&&sample?headPose(sample):null;
 const relative=lock&&sample?closure(sample,lock):null;
 const exit=()=>{if(real)disable();stop();close?.();};
 const editable=!locked && (!!sample || !real);
 const actions=<Stack spacing={.75} className="teaching-actions">
    <Typography variant="caption" color={preview?.hit?'warning.main':'text.secondary'} role="status">
     {preview?.hit?'路径受阻 · 可能碰到'+preview.hit:status||(real?'真车左臂 · 关节限位直达':!sample?'仅预览 · 等待仿真反馈':calibrationPreview?'仿真标定 · 路径避碰已暂停':preview?(preview.path.length>1?'绕行 · 经过 1 个中间姿态':'直达 · 未检出干涉'):'仅检查本臂、另一臂和底盘')}
    </Typography>
    <Stack direction="row" spacing={1}>
     <Button fullWidth variant="contained" disableElevation startIcon={<Play size={16}/>} disabled={busy||!!alignment||!enabled||!connected||locked||!sample||!plan||!reachable||!preview||!!preview.hit} onClick={execute}>{lock?"双臂同步执行":running&&!locked?"更新目标":"执行目标"}</Button>
     <Button color="error" variant="outlined" sx={{minWidth:86,flexShrink:0,whiteSpace:'nowrap'}} disabled={!real&&!running} startIcon={<Square size={14}/>} onClick={()=>real?disable():stop()}>{real?"全轴失能":"停止"}</Button>
    </Stack>
 </Stack>;
 const content=<>
  <Stack direction="row" sx={{alignItems:'center',gap:1.5,px:2,py:1,borderBottom:1,borderColor:'divider',flexWrap:'wrap'}}>
   {real ? <><Crosshair size={20}/><Typography id={titleId} variant="subtitle1" sx={{fontWeight:600}}>{realTeachingTitle}</Typography></> :
    <Typography variant="body2" sx={{display:'flex',alignItems:'center',gap:.75,color:sample?'success.main':'text.secondary'}}>
     <Crosshair size={16}/>{!sample?'离线预览':connected?'操控中':'实时反馈'}
    </Typography>}
   <ToggleButtonGroup aria-label="示教机械臂" size="small" exclusive value={side} disabled={running||real} onChange={(_,s)=>{if(s!==null){session.current?.reset();choose(s);}}}>
    <ToggleButton value={0}>左臂</ToggleButton><ToggleButton value={1}>右臂</ToggleButton>
   </ToggleButtonGroup>
   <Box sx={{flex:1}}/>{controls}
   {real&&<IconButton aria-label="退出示教" onClick={exit}><X size={18}/></IconButton>}
  </Stack>
  <Box className={real?undefined:'teaching-grid'} sx={real?{display:'grid',gridTemplateColumns:{xs:'1fr',md:'minmax(0,1fr) 360px'},flex:1,minHeight:0,overflow:'auto'}:{}}>
   <Box sx={{p:1.5,minHeight:300,position:'relative'}}>
    <ArmPoseScene realtime={!!response} attached={!!lock} paired={pairedSolution} side={side} mode={mode} actual={sample??[zero,zero]} goal={alignment?fk(aligned):goal} solution={alignment?aligned:solution} onMove={move} disabled={!editable||!!alignment}>
    <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_,v)=>{if(v)setMode(v);}} sx={{position:'absolute',top:24,left:24,bgcolor:'background.paper'}}>
     <ToggleButton value="translate" sx={{gap:.75}}><Move3d size={16}/>位置</ToggleButton>
     <ToggleButton value="rotate" sx={{gap:.75}}><Rotate3d size={16}/>姿态</ToggleButton>
    </ToggleButtonGroup>
    <Box sx={{position:'absolute',bottom:26,left:26,fontSize:13,color:'text.secondary',pointerEvents:'none'}}>
     {real ? (sample?'实心 · 当前　青色 · 解算　橙点 · 目标':'等待关节反馈') :
      <span className="pose-legend"><span>{sample?'当前':'参考'}</span><span>预览</span><span>目标</span></span>}
    </Box>
    </ArmPoseScene>
   </Box>
   <Stack className={real?undefined:'teaching-settings'} sx={{minWidth:0,minHeight:0,borderLeft:1,borderColor:'divider'}}>
    <Stack spacing={1.5} className={real?undefined:'teaching-scroll'} sx={{p:real?2.2:1.75,overflow:real?{md:'auto'}:undefined}}>
    {head&&relative&&<Box role="status" sx={{p:1,bgcolor:'action.selected',borderRadius:1}}>
     <Typography variant="subtitle2">双臂联动 · {side?'右':'左'}臂为目标参考</Typography>
     <Typography variant="body2">相对误差 {relative.mm.toFixed(2)} mm · {relative.degrees.toFixed(2)}°</Typography>
     <Typography variant="body2">头部距 CAD 原位约 {(1000*head.p.distanceTo(seat)).toFixed(1)} mm · 姿态差 {(head.r.angleTo(new Quaternion())/rad).toFixed(1)}°</Typography>
     <Button disabled={running} onClick={()=>move(headGoal(side,true))}>预览装车预备位</Button>
     <Typography variant="caption" component="div">预备位在 CAD 原位上方 300 mm，保持双吸附。橙色为 CAD 原位，青色为规划目标。</Typography>
     <Typography variant="caption">保持两吸附点的相对位姿。{pairPreview?'预计用时 '+pairPreview.duration.toFixed(2)+' 秒':'选择任一侧设置共同目标'}</Typography>
    </Box>}
    <Stack direction="row" sx={{alignItems:'center'}}>
     <Typography variant="subtitle2" sx={{flex:1}}>基座坐标系</Typography>
     <Button size="small" startIcon={<RotateCcw size={15}/>} disabled={running} onClick={()=>{session.current?.reset();}}>{sample||real?'同步当前':'重置预览'}</Button>
    </Stack>
    <Box sx={{display:'grid',alignItems:'center',gridTemplateColumns:'24px minmax(0,1fr) minmax(78px,1.2fr) 24px',gap:.75,fontSize:13,fontVariantNumeric:'tabular-nums'}}>
     <span/><Typography variant="caption" align="right">当前姿态</Typography><Typography variant="caption" align="right">末端目标</Typography><span/>
     {labels.map((label,i)=><Box key={label} sx={{display:'contents'}}>
      <span>{label}</span><Box sx={{textAlign:'right',color:'text.secondary'}}>{sample?current[i].toFixed(1):'—'}</Box>
      <NumberField label={'目标'+label} value={values[i]} min={i<3?-1000:-180} max={i<3?1000:180} disabled={!editable} change={v=>{const next=values.slice();next[i]=v;move(pose(next));}}/>
      <Typography variant="caption">{i<3?'mm':'°'}</Typography>
     </Box>)}
    </Box>
    <Box sx={{borderTop:1,borderColor:'divider',pt:1.4}}>
     <Typography variant="body2" color={reachable?'text.secondary':'warning.main'}>{real&&!sample?'等待反馈':!plan?'拖动坐标轴或输入目标':lock&&!pairedSolution?'等待双臂可行解':(reachable?'预计误差':'无法精确到达')+'　'+error.mm.toFixed(1)+' mm · '+error.degrees.toFixed(1)+'°'}</Typography>
     {plan&&!reachable&&<Button size="small" onClick={()=>session.current?.adopt()}>采用预览姿态</Button>}
    </Box>
    {side===0&&!lock&&(sample||real)&&<Stack spacing={1}>
     <MotionLimit label="运动速度上限" path="/speed" unit="rad/s" min={.02} max={settings?.maxSpeed} value={settings?.speed} online={!!sample} local={real?undefined:updateSim}/>
     <MotionLimit label="加速度上限" path="/acceleration" unit="rad/s²" min={settings?.minAcceleration} max={settings?.maxAcceleration} value={settings?.acceleration} online={!!sample} local={real?undefined:updateSim}/>
     <Box>
      <Typography variant="body2">当前电机角速度 · rad/s</Typography>
      <Box sx={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',fontVariantNumeric:'tabular-nums'}}>
       {names.map((name,i)=>{
        const v=sample?velocities?.[i]:null;
        return <Box key={name}><Typography variant="caption" color="text.secondary">{i+1} · {name}</Typography>
         <Typography variant="body2">{typeof v==='number'&&Number.isFinite(v)?(v>0?'+':'')+v.toFixed(3):'—'}</Typography>
        </Box>;
       })}
      </Box>
     </Box>
    </Stack>}
    {real&&typeof calibration?.enabled==='boolean'&&<Stack spacing={.75}>
     <Stack direction="row" sx={{alignItems:'center',justifyContent:'space-between'}}>
      <Typography variant="body2">LADRC 扰动补偿 · {sample?(calibration.adrcStatus??(calibration.enabled?'开启':'旁路')):'等待反馈'}</Typography>
      <Switch size="small" slotProps={{input:{'aria-label':'LADRC 扰动补偿'}}} checked={calibration.enabled}
       disabled={!sample||busy} onChange={(_,on)=>void control(on?'adrc-on':'adrc-off')}/>
     </Stack>
     <Stack direction="row" spacing={1}>
      <Button fullWidth size="small" variant="outlined" disabled={!sample||busy||!!alignment||phase==='back'}
       onClick={()=>void control(returning?'cancel-return':'arm-return')}>{returning?'取消自动回位':'记录往返起点'}</Button>
      <Button fullWidth size="small" variant="outlined" disabled={!sample||busy||!!alignment||phase==='back'}
       onClick={()=>void control('home')}>{calibration.homeEnablesAdrc&&!calibration.enabled?'开启 LADRC 并回位':'立即回位'}</Button>
     </Stack>
     <Typography variant="caption" color="text.secondary">{sample?phaseText[phase??'idle']:'等待反馈'} · 回位后保持使能，保持网页在线</Typography>
     {controlError&&<Typography variant="caption" color="error">{controlError}</Typography>}
     <Box component="details">
      <Typography component="summary" variant="body2" sx={{cursor:'pointer',display:'list-item'}}>
       低速与制动调试 · {sample?(trialSummary.join(' · ')||'全部关闭'):'等待反馈'}
      </Typography>
      <Stack spacing={1} sx={{mt:1}}>
     {calibration.ripple&&<Box>
      <Typography variant="subtitle2">低速与制动波动抑制</Typography>
      {Object.entries(calibration.ripple).map(([id,r])=>{
       const i=Number(id)-1;
       const last=calibration.damping?.[id]?.last;
       return <Stack key={id} direction="row" sx={{alignItems:'center',justifyContent:'space-between'}}>
        <Box sx={{fontVariantNumeric:'tabular-nums'}}>
         <Typography variant="body2">{names[i]}部 · {sample?r.nm.toFixed(3)+' Nm':'等待反馈'}</Typography>
         {sample&&r.weight!=null&&<Typography sx={{display:'block'}} variant="caption">
          当前权重 {Math.round(r.weight*100)}% · {r.brake?'上次制动（'+(r.brake.enabled?'开':'关')+'）速度误差标准差 '+r.brake.std.toFixed(3)+' rad/s':'等待完整制动'}
         </Typography>}
         {sample&&<Typography variant="caption" color="text.secondary">
          {last?.flatMs!=null?'编码器最长不变 '+last.flatMs+' ms':'等待 2 秒匀速段'}
         </Typography>}
        </Box>
        <Switch size="small" slotProps={{input:{'aria-label':names[i]+'部低速波动抑制'}}} checked={r.enabled}
         disabled={!sample||busy} onChange={(_,on)=>void control('ripple-'+axes[i]+(on?'-on':'-off'))}/>
       </Stack>;
      })}
     </Box>}
     {calibration.friction&&<Box>
      <Typography variant="subtitle2">低速摩擦前馈试验</Typography>
      {Object.entries(calibration.friction).map(([id,ff])=>{
       const i=Number(id)-1;
       return <Stack key={id} direction="row" sx={{alignItems:'center',justifyContent:'space-between'}}>
        <Typography variant="body2" sx={{fontVariantNumeric:'tabular-nums'}}>
         {names[i]}部 · {sample?ff.nm.toFixed(3)+' Nm':'等待反馈'}
        </Typography>
        <Switch size="small" slotProps={{input:{'aria-label':names[i]+'部摩擦前馈'}}} checked={ff.enabled}
         disabled={!sample||busy} onChange={(_,on)=>void control('friction-'+axes[i]+(on?'-on':'-off'))}/>
       </Stack>;
      })}
      <Typography variant="caption" color="text.secondary">随目标速度渐入，静止或达到 0.15 rad/s 时归零</Typography>
     </Box>}
     {calibration.damping?<Box>
      <Typography variant="subtitle2">MIT 低速阻尼试验</Typography>
      {Object.entries(calibration.damping).map(([id,gain])=>{
       const i=Number(id)-1;
       const label=names[i]+'部低速阻尼试验';
       return <Stack key={id} direction="row" sx={{alignItems:'center',justifyContent:'space-between'}}>
        <Box sx={{fontVariantNumeric:'tabular-nums'}}>
         <Typography variant="body2">{names[i]}部 · Kd {gain.kd.toFixed(2)}</Typography>
         {sample&&gain.last&&<Typography variant="caption" color="text.secondary">
          {gain.last.speed.toFixed(2)} rad/s · Kd {gain.last.kd.toFixed(2)} · σ {gain.last.std.toFixed(4)}
         </Typography>}
        </Box>
        <Switch size="small" slotProps={{input:{'aria-label':label}}} checked={gain.enabled}
         disabled={!sample||busy} onChange={(_,on)=>void control(axes[i]+(on?'-on':'-off'))}/>
       </Stack>;
      })}
      <Typography variant="caption" color="text.secondary">σ 为最近 2 秒匀速段的编码器速度标准差（rad/s）</Typography>
     </Box>:typeof calibration.wristDamping==='boolean'&&<Stack direction="row" sx={{alignItems:'center',justifyContent:'space-between'}}>
      <Typography variant="body2">腕部低速阻尼试验 · Kd {calibration.wristKd?.toFixed(2)}</Typography>
      <Switch size="small" slotProps={{input:{'aria-label':'腕部低速阻尼试验'}}} checked={calibration.wristDamping}
       disabled={!sample||busy} onChange={(_,on)=>void control(on?'wrist-on':'wrist-off')}/>
     </Stack>}
      </Stack>
     </Box>
    </Stack>}
    {sample&&side===0&&<Typography variant="caption" sx={{fontVariantNumeric:'tabular-nums'}}>
     相对自然折叠　肩 {(q[1]/rad).toFixed(2)}°　肘 {(q[2]/rad).toFixed(2)}°　腕 {(q[3]/rad-38).toFixed(2)}°
    </Typography>}
    {real&&feedback&&sample&&<Box>
     <Typography variant="subtitle2">逐轴对齐 · 编码器 rad / 关节角 °</Typography>
     {feedback.raw.map((v,i)=><Button key={i} fullWidth size="small" variant={alignment?.index===i?'outlined':'text'}
      onClick={()=>{setReadings(['','']);setSaved('');session.current?.reset();setAlignment({index:i,raw:v});}}>
      {i+1} {names[i]}　{v.toFixed(5)}　{(q[i]/rad).toFixed(2)}°　{Math.round(feedback.shifts[i]/(2*Math.PI))} 圈
     </Button>)}
     {alignment&&<Stack spacing={1}>
      <Typography variant="caption">{alignment.index===0?'从上往下看，以车头为零，逆时针为正。':'按基座水平面测量方管长边。上臂从肩指向肘，以朝后为零，向上为正。前臂从肘指向腕，磁铁外法线朝吸附侧，均以朝前为零，向上为正。'}</Typography>
      {fields.map((label,i)=><label key={label}>{label}（°）
       <input type="number" step="any" min="-180" max="180" value={readings[i]}
        onChange={e=>setReadings(readings.map((v,k)=>k===i?e.target.value:v))}/>
      </label>)}
      <Typography variant="caption">{measured===null?'等待实测角度':valid?'计算关节角 '+(measured/rad).toFixed(3)+'°':'超出模型行程，请核对测量方向'}</Typography>
      <Stack direction="row"><Button disabled={!valid||busy} onClick={()=>saveAxis(false)}>保存本轴</Button>
       <Button disabled={busy} onClick={()=>saveAxis(true)}>恢复默认</Button><Button onClick={()=>setAlignment(null)}>取消</Button></Stack>
     </Stack>}
     <Typography variant="caption">{saved}</Typography>
    </Box>}
    {real&&calibration&&<Box component="details">
     <summary>MIT 重力前馈 · {calibration.message}</summary>
     <Box sx={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',fontSize:13,textAlign:'right',fontVariantNumeric:'tabular-nums',my:1}}>
      <span>关节</span><span>前馈 Nm</span><span>反馈 Nm</span><span>误差 rad</span>
      {calibration.rows.map((row,i)=><Box key={i} sx={{display:'contents'}}>
       <span>{names[i]}</span>{row.map((v,j)=><span key={j}>{v.toFixed(3)}</span>)}
      </Box>)}
     </Box>
     {calibration.adrc&&sample&&<Box sx={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',textAlign:'right',fontSize:13,fontVariantNumeric:'tabular-nums',my:1}}>
      <span>关节</span><span>估计 Nm</span><span>补偿 Nm</span>
      {Object.entries(calibration.adrc).map(([id,pair])=><Box key={id} sx={{display:'contents'}}>
       <span>{names[Number(id)-1]}</span>{pair.map((v,i)=><span key={i}>{v.toFixed(3)}</span>)}
      </Box>)}
     </Box>}
     <Typography variant="caption">保持静止、无外力接触时采样。校正会改变保持力矩，可能带动机械臂。</Typography>
     <Stack direction="row">{(['sample','reset'] as const).map((key,i)=><Button key={key} disabled={!sample||busy}
      onClick={() => session.current?.calibrate(key)}>
      {i?'恢复模型':'采样并应用'}</Button>)}</Stack>
    </Box>}
    <Button size="small" sx={{justifyContent:'space-between'}} onClick={()=>setFine(!fine)} aria-expanded={fine} endIcon={fine?<ChevronUp size={16}/>:<ChevronDown size={16}/>}>关节微调</Button>
    {fine&&limits(side).map(([min,max],i)=><Box key={i} sx={{display:'grid',gridTemplateColumns:'36px 1fr 86px',gap:1,alignItems:'center',fontSize:13}}>
     <span>{names[i]}</span>
     <input style={{minWidth:0,width:'100%',accentColor:'#6750a4'}} type="range" aria-label={names[i]+'角度'} min={min/rad} max={max/rad} step=".1" value={solution[i]/rad} disabled={!editable} onChange={e=>adjust(i,+e.target.value)}/>
     <NumberField label={names[i]+'微调'} min={min/rad} max={max/rad} value={solution[i]/rad} disabled={!editable} change={v=>adjust(i,v)}/>
    </Box>)}
    {fine&&!real&&side===0&&sample&&<Box sx={{fontVariantNumeric:'tabular-nums'}}>
     <Typography variant="caption">仿真反馈 · 编码器按标定圈显示，单位 rad</Typography>
     {encoderTargets(q).map((p,i)=>{
      const {soft,plan}=encoderBounds(i);
      const interval=(v:number[])=>v.map(x=>x.toFixed(4)).join(' 至 ');
      const outside=soft&&(p<soft[0]||p>soft[1]);
      return <Box key={names[i]} sx={{my:.75}}>
       <Typography variant="body2" color={outside?'warning.main':'text.primary'}>
        {names[i]}　{(q[i]/rad).toFixed(2)}°　编码器 {p.toFixed(4)} {outside?'· 超出软限位':''}
       </Typography>
       <Typography variant="caption" component="div">软限位　{soft?interval(soft):'未标定'}</Typography>
       <Typography variant="caption" component="div">规划范围　{interval(plan)}</Typography>
      </Box>;
     })}
     <Typography variant="caption">基座传动比由行程估算</Typography>
    </Box>}
    {!real&&side===1&&<Typography variant="caption">右臂沿用模型参数，未实测标定</Typography>}
    {fine&&side===0&&plan&&<Typography variant="caption">左臂编码器目标（标定圈，rad） {encoderTargets(solution).map((x,i)=>(i+1)+'号 '+x.toFixed(3)).join(' · ')}</Typography>}
    {accessories}
    {real&&actions}
    </Stack>
    {!real&&actions}
   </Stack>
  </Box>
 </>;
 return real ? <Dialog open onClose={exit} maxWidth="lg" fullWidth aria-labelledby={titleId} slotProps={{paper:{sx:{m:1.5,width:'calc(100% - 24px)',height:'min(800px,94vh)',maxHeight:'94vh'}}}}>{content}</Dialog> : content;
}

function MotionLimit({label,path,unit,min,max,value,online,local}:{
 label:string;path:'/speed'|'/acceleration';unit:string;min?:number;max?:number;value?:number;online:boolean;local?:(path:string,v:number)=>void;
}){
 const [draft,setDraft]=useState<number|null>(null);
 const [failed,setFailed]=useState(false);
 // Keep the thumb under the pointer until the server echoes the new value.
 useScoped(() => {
  if (draft === null) return;
  if (!online || draft === value) { setDraft(null); return; }
  return Effect.delay(Effect.sync(() => setDraft(null)), 500);
 }, [draft, value, online]);
 const write = useScoped(() => local || !online ? undefined :
  motionSettings(path, () => { setFailed(true); setDraft(null); }), [path, !!local, online]);
 function change(next:number) {
  if (local) { local(path, next); return; }
  setDraft(next);
  setFailed(false);
  write.current?.(next);
 }
 const ready=online&&[min,max,value].every(Number.isFinite);
 const current=draft??value;
 return <Box component="label" sx={{display:'grid',gap:.5}}>
  <Stack direction="row" sx={{justifyContent:'space-between'}}>
   <Typography variant="body2">{label}</Typography>
   <Typography variant="body2" sx={{fontVariantNumeric:'tabular-nums'}}>{ready?current?.toFixed(2):'—'} {unit}</Typography>
  </Stack>
  <input aria-label={label} type="range" min={min} max={max} step=".01" value={current??0}
   style={{width:'100%',accentColor:'#6750a4'}} disabled={!ready}
   onChange={e=>void change(e.target.valueAsNumber)}/>
  {failed&&<Typography variant="caption" color="error">设置失败，请重试</Typography>}
 </Box>;
}

export function RealTeaching(){
 const run=useRef<TeachingRun|null>(null);
 const [closed,setClosed]=useState(false);
 if(closed)return <Typography>已退出真车示教，请查看台架失能状态。</Typography>;
 return <ArmTeaching real robot="heavy" enabled connected side={0} choose={()=>{}} gain={1}
  run={run} controls={<Typography color="error">实机左臂 · 右臂为参考模型</Typography>}
  unlockUntil={()=>0} close={()=>setClosed(true)}/>;
}
