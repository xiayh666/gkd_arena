import {submitMission} from './mission';
import {useTaskSlot} from '../ui/useTaskSlot';
import type {SimResponse} from '../simulation/runtime';
import {workspaceResponse} from '../downloads/workspace';
import {useEffect,useState} from 'react';
import {ToggleButton,ToggleButtonGroup,Accordion,AccordionDetails,AccordionSummary,Box,Button,Chip,Divider,FormControlLabel,IconButton,InputAdornment,LinearProgress,Stack,Switch,Tab,Tabs,TextField,Tooltip,Typography} from '@mui/material';
import {Activity,ChevronDown,MapPin,Play,RefreshCw,RotateCcw,Route,SlidersHorizontal,Square,Trash2,Undo2} from 'lucide-react';
import {useNotifications} from '../ui/notifications';
import type {NavigationResult} from './navigation-view';
import {mppiGroups,type MppiConfig} from './navigation-tuning';
import {useNavigationTuning} from './useNavigationTuning';
import {navigationStates as states,navigationReasons as reasons,astarStates} from './navigation-status';
import NavigationRouteLibrary from './NavigationRouteLibrary';

export default function NavigationRouteControls({robot,value,route,setRoute,editing,setEditing,storageKey='navigation',onPreviewConfig,response,paused=false}:{response?:SimResponse;paused?:boolean;robot:string;value:NavigationResult|null;route:[number,number][];setRoute:(route:[number,number][])=>void;editing:boolean;setEditing:(value:boolean)=>void;storageKey?:string;onPreviewConfig?:(config:MppiConfig)=>void}){
 const notify=useNotifications(),[busy,setBusy]=useState(false),[tab,setTab]=useState('route');
 const snapshot=value?.available?value.snapshot:null,plan=snapshot?.planning;
 const sac=plan?.sampling==='sac_mecanum_pretrained';
 const [chosen,setController]=useState('mppi');
 const controller=plan?.controller??chosen;
 const astar=controller==='astar'||plan?.sampling==='astar_tracking';
 const algorithm=sac?'SAC':astar?'A*':'MPPI';
 const groups=sac?mppiGroups.map(group=>({...group,fields:group.fields.filter(field=>['max_speed','acceleration','radius','tolerance','corridor'].includes(field.key))})).filter(group=>group.fields.length)
   :astar?mppiGroups.map(group=>({...group,fields:group.fields.filter(field=>!['samples','temperature','noise','noise_correlation_s','noise_forward_scale','noise_lateral_scale','smoothness_weight','path_weight','goal_weight'].includes(field.key))})).filter(group=>group.fields.length):mppiGroups;
 const tuning=useNavigationTuning(robot,value,storageKey,response),[accepted,setAccepted]=useState(false);
 useEffect(()=>{onPreviewConfig?.(tuning.config);},[onPreviewConfig,tuning.config.radius,tuning.config.margin,tuning.config.obstacle_weight]);
 useEffect(()=>{setAccepted(false);},[robot,value?.runtime_generation,snapshot?.source_epoch,snapshot?.resets]);
 const submission = useTaskSlot();
 useEffect(() => {
  setBusy(false);
  return submission.cancel;
 }, [robot, value?.runtime_generation, submission]);
 async function submit(enabled:boolean){
  if(!snapshot?.generation||!value?.runtime_generation)return;
  if(enabled&&Object.keys(tuning.errors).length){setTab('mppi');notify('请修正参数后再开始导航','warning');return;}
  if (submission.busy) return;
  setBusy(true);
  const request = submitMission(response ?? workspaceResponse, robot, {
   runtime_generation: value.runtime_generation, generation: snapshot.generation,
   source_epoch: snapshot.source_epoch ?? 0, resets: snapshot.resets ?? 0,
   enabled, route, config: tuning.config, ...(response ? {controller} : {}),
  });
  await submission.start(request, {
   success(reply) {
    setAccepted(enabled);
    setEditing(false);
    if (enabled) tuning.markStarted(reply);
    notify(enabled ? '导航已启动并申请接管' : '导航已取消并释放接管', 'success');
   },
   failure: error => notify(error.message || '任务请求失败', 'error'),
   settled: () => setBusy(false),
  });
 }
 const metrics=[['剩余距离',plan?.remaining_distance==null?'—':`${plan.remaining_distance.toFixed(2)} m`],['计算耗时',plan?.compute_ms==null?'—':`${plan.compute_ms.toFixed(1)} ms`],['指令速度',plan?.command_world?`${Math.hypot(...plan.command_world.slice(0,2)).toFixed(2)} m/s`:'—'],['安全样本',plan?.valid_samples==null?'尚未采样':`${plan.valid_samples}（共 ${plan.total_samples}）`]];
 const ess=plan?.effective_samples,total=plan?.total_samples,essRatio=ess!=null&&total?Math.min(100,100*ess/total):null;
 const point=(p?:[number,number]|null)=>p?`${p[0].toFixed(2)}, ${p[1].toFixed(2)}`:'—';
 return <Box aria-label="路线与局部规划" sx={{height:'100%',minHeight:0,display:'flex',flexDirection:'column',bgcolor:'background.paper','& .MuiOutlinedInput-root':{borderRadius:'8px'}}}>
  <Stack spacing={1.25} sx={{p:2}}>
   {response&&<Stack spacing={.75}>
    <ToggleButtonGroup size="small" exclusive fullWidth aria-label="局部规划算法" value={controller}
      onChange={(_,value)=>{if(value)setController(value);}} disabled={busy||!!plan?.mission_id}>
      <ToggleButton value="mppi">MPPI</ToggleButton><ToggleButton value="astar">A*</ToggleButton>
    </ToggleButtonGroup>
    {snapshot?.planner_error?<Typography variant="caption" color="error">规划器不可用 · {snapshot.planner_error}</Typography>
      :paused?<Typography variant="caption" color="text.secondary">仿真已暂停</Typography>
      :snapshot?.planner_ready===false?<Typography variant="caption" color="text.secondary">正在加载本地规划器…</Typography>
      :snapshot?.localization_ready===false?<Typography variant="caption" color="text.secondary">正在等待雷达定位稳定…</Typography>:null}
   </Stack>}
   <Stack direction="row" spacing={1}>
    <Button variant="contained" disableElevation startIcon={<Play size={16}/>} disabled={busy||paused||!!snapshot?.planner_error||snapshot?.planner_ready===false||snapshot?.localization_ready===false||snapshot?.state!=='tracking'||!snapshot?.support_grid||route.length<2} onClick={()=>void submit(true)} sx={{flex:1}}>开始导航</Button>
    <Tooltip title="取消当前导航任务并释放导航接管"><span><IconButton aria-label="停止导航" disabled={busy||!snapshot||(!accepted&&(!plan||plan.state==='idle'))} onClick={()=>void submit(false)} sx={{border:1,borderColor:'divider',borderRadius:2}}><Square size={18}/></IconButton></span></Tooltip>
   </Stack>
   <Stack direction="row" spacing={1}><Chip size="small" variant="outlined" label={sac&&plan?.state==='following_route'?'前往目标':states[plan?.state??'idle']??'等待规划数据'} color={plan?.state==='reached'?'success':plan?.state==='blocked'?'warning':'default'}/>{sac&&<Chip size="small" color="primary" variant="outlined" label="SAC 策略"/>}</Stack>
   {plan?.control_link?.control_source&&<Typography variant="body2" color="text.secondary">{plan.control_link.control_source==='remote'?'遥控已接管':plan.control_link.control_source==='navigation'?(plan.control_link.robot_state==='initializing'?'导航接管 · 初始化中':plan.control_link.command_enabled?'导航接管 · 执行中':'导航已接管'):plan.control_link.control_source==='none'?'当前无控制源':'等待控制权状态'}</Typography>}
   {!astar&&plan?.path_source?.startsWith('astar')&&<Chip size="small" variant="outlined" color="primary" label="A* 局部辅助" sx={{alignSelf:'flex-start'}}/>}
   {plan?.path_source?.startsWith('weighted_grid')&&<Chip size="small" variant="outlined" color="primary" label="加权栅格局部辅助" sx={{alignSelf:'flex-start'}}/>}
   {plan?.reason&&reasons[plan.reason]&&<Typography variant="body2" color="text.secondary">{reasons[plan.reason]}</Typography>}
  </Stack>
  <Tabs value={tab} onChange={(_,next)=>setTab(next)} variant="fullWidth" aria-label="导航检查器" sx={{minHeight:44,borderBottom:1,borderColor:'divider','& .MuiTab-root':{minWidth:0,minHeight:44,px:1},'& .MuiTabs-indicator':{top:0,bottom:'auto'}}}>
   <Tab value="route" icon={<Route size={17}/>} iconPosition="start" label="路线"/>
   <Tab value="mppi" icon={<SlidersHorizontal size={17}/>} iconPosition="start" label={algorithm}/>
   <Tab value="diagnostics" icon={<Activity size={17}/>} iconPosition="start" label="诊断"/>
  </Tabs>
  <Box role="tabpanel" aria-label={tab==='route'?'路线设置':tab==='mppi'?(sac?'SAC 运行约束':algorithm+' 参数'):'导航诊断'} sx={{flex:1,minHeight:0,overflow:'auto'}}>
   {tab==='route'&&<Stack spacing={2} sx={{p:2}}>
    <NavigationRouteLibrary storageKey={storageKey} robot={robot} value={value} route={route} setRoute={setRoute}/>
    <Divider/>
    <Stack direction="row" spacing={.5} sx={{alignItems:'center'}}>
     <Tooltip title="单击栅格添加路线点，拖动平移地图"><span><Button size="small" startIcon={<MapPin size={16}/>} variant={editing?'contained':'outlined'} disableElevation onClick={()=>setEditing(!editing)} disabled={!snapshot?.grid}>绘制路线</Button></span></Tooltip>
     <Box sx={{flex:1}}/>
     <Tooltip title="撤销路线点"><span><IconButton size="small" aria-label="撤销路线点" disabled={!route.length} onClick={()=>setRoute(route.slice(0,-1))}><Undo2 size={17}/></IconButton></span></Tooltip>
     <Tooltip title="清空路线"><span><IconButton size="small" aria-label="清空路线" disabled={!route.length} onClick={()=>setRoute([])}><Trash2 size={17}/></IconButton></span></Tooltip>
    </Stack>
    <Typography variant="body2" color="text.secondary">{route.length} 个路线点 · 里程计坐标 · 米</Typography>
    {!route.length&&<Typography variant="body2" color="text.secondary">开启绘制后，在地图中依次点选路线。</Typography>}
    <Stack component="ol" spacing={1} sx={{listStyle:'none',m:0,p:0}}>{route.map((p,index)=><Stack component="li" direction="row" key={index} spacing={1} sx={{alignItems:'center'}}>
     <Typography variant="caption" sx={{width:20,textAlign:'center',color:'text.secondary'}}>{index+1}</Typography>
     {([0,1] as const).map(axis=><TextField key={`${index}-${axis}-${p[axis]}`} label={axis===0?'X':'Y'} defaultValue={Number(p[axis].toFixed(3))} type="number" size="small" onBlur={e=>{if(!e.target.value.trim()||!Number.isFinite(Number(e.target.value))||Math.abs(Number(e.target.value))>=1e6){e.target.value=String(p[axis]);return;}setRoute(route.map((old,i)=>i===index?axis===0?[Number(e.target.value),old[1]]:[old[0],Number(e.target.value)]:old));}} sx={{flex:1,minWidth:0}} slotProps={{htmlInput:{step:.1,'aria-label':`路线点 ${index+1} ${axis===0?'X':'Y'}`}}}/>)}
     <IconButton size="small" aria-label={`删除路线点 ${index+1}`} onClick={()=>setRoute(route.filter((_,i)=>i!==index))}><Trash2 size={15}/></IconButton>
    </Stack>)}</Stack>
    <Divider/>
    <Stack spacing={1}>{(sac?[['最终目标',plan?.goal],['当前路点',plan?.controller_goal]]:[['原目标',plan?.goal],['路线临时点',plan?.local_goal],['局部通行点',plan?.effective_goal],['局部跟踪点',plan?.controller_goal]]).map(([label,p])=><Stack key={String(label)} direction="row" sx={{justifyContent:'space-between'}}><Typography variant="body2" color="text.secondary">{String(label)}</Typography><Typography variant="body2" sx={{fontVariantNumeric:'tabular-nums'}}>{point(p as [number,number]|null)}</Typography></Stack>)}</Stack>
   </Stack>}
   {tab==='mppi'&&<Box>
    <Stack spacing={1} sx={{p:2,pb:1}}>
     <Stack direction="row" sx={{alignItems:'center',justifyContent:'space-between'}}><Chip size="small" variant="outlined" label={tuning.state} color={tuning.state==='已生效'?'success':tuning.state==='应用失败'||tuning.state==='参数有误'?'error':'default'}/><Box><Tooltip title="读取运行参数"><span><IconButton size="small" aria-label="读取运行参数" disabled={!plan?.config||tuning.busy} onClick={tuning.readRunning}><RefreshCw size={17}/></IconButton></span></Tooltip><Tooltip title="恢复默认参数"><IconButton size="small" aria-label="恢复默认参数" onClick={tuning.reset}><RotateCcw size={17}/></IconButton></Tooltip></Box></Stack>
     <Typography variant="caption" color="text.secondary">运行中修改后自动应用，停止时用于下次导航。</Typography>
     {sac?<Tooltip title="开启时约束机器人中心与预测轨迹在给定路线两侧的走廊内"><FormControlLabel sx={{mx:0,justifyContent:'space-between'}} labelPlacement="start" label={<Typography variant="body2">限制路线走廊</Typography>} control={<Switch checked={tuning.config.corridor_enabled} onChange={(_,checked)=>tuning.change('corridor_enabled',String(checked))} slotProps={{input:{'aria-label':'限制路线走廊'}}}/>}/></Tooltip>:<Typography variant="caption" color="text.secondary">{astar?'根据栅格代价和车体足迹寻找通行路径。':'路线范围为软偏好，允许绕障和偏离后返回。'}</Typography>}
     {!sac&&<Tooltip title="开启后足迹重叠时立即停止；关闭时尝试安全低速脱离"><FormControlLabel sx={{mx:0,justifyContent:'space-between'}} labelPlacement="start" label={<Typography variant="body2">调试模式：重叠时停止</Typography>} control={<Switch checked={tuning.config.debug_overlap_stop} onChange={(_,checked)=>tuning.change('debug_overlap_stop',String(checked))} slotProps={{input:{'aria-label':'调试模式：重叠时停止'}}}/>}/></Tooltip>}
     {!sac&&<Tooltip title="对实际速度偏离局部路线的横向分量进行 PID 修正"><FormControlLabel sx={{mx:0,justifyContent:'space-between'}} labelPlacement="start" label={<Typography variant="body2">速度方向 PID</Typography>} control={<Switch checked={tuning.config.velocity_pid_enabled} onChange={(_,checked)=>tuning.change('velocity_pid_enabled',String(checked))} slotProps={{input:{'aria-label':'启用速度方向 PID'}}}/>}/></Tooltip>}
     {sac?<Typography variant="body2" color="text.secondary">动作尺度由加载的模型决定，转向作用于虚拟导航坐标系。这里调整运行约束，网络权重保持不变。</Typography>:<Typography variant="body2">预测时长 {(tuning.config.steps*tuning.config.dt).toFixed(2)} s</Typography>}
    </Stack>
    {groups.map(group=><Accordion key={group.title} defaultExpanded disableGutters elevation={0} sx={{'&:before':{display:'none'},borderBottom:1,borderColor:'divider','&.Mui-expanded':{m:0}}}>
     <AccordionSummary expandIcon={<ChevronDown size={17}/>} sx={{minHeight:44,'& .MuiAccordionSummary-content':{my:1}}}><Typography variant="subtitle2">{group.title}</Typography></AccordionSummary>
     <AccordionDetails sx={{px:2,pb:2,pt:1,display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:1.5}}>{group.fields.map(parameter=><Tooltip key={parameter.key} title={parameter.help} placement="left" arrow><TextField size="small" label={parameter.label} type="number" disabled={sac&&parameter.key==='corridor'&&!tuning.config.corridor_enabled} value={tuning.draft[parameter.key]} onChange={e=>tuning.change(parameter.key,e.target.value)} onBlur={()=>void tuning.commit()} error={!!tuning.errors[parameter.key]} helperText={tuning.errors[parameter.key]} slotProps={{htmlInput:{min:parameter.min,max:Number.isFinite(parameter.max)?parameter.max:undefined,step:parameter.step},input:{endAdornment:parameter.unit?<InputAdornment position="end" sx={{'& p':{fontSize:11}}}>{parameter.unit}</InputAdornment>:undefined}}}/></Tooltip>)}</AccordionDetails>
    </Accordion>)}
   </Box>}
   {tab==='diagnostics'&&<Stack spacing={2} sx={{p:2}}>
    <Box sx={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:2}}>{metrics.filter(([label])=>(!sac&&!astar)||label!=='安全样本').map(([label,text])=><Box key={label}><Typography variant="caption" color="text.secondary">{label}</Typography><Typography variant="body1" sx={{fontWeight:600,fontVariantNumeric:'tabular-nums'}}>{text}</Typography></Box>)}</Box>
    {!sac&&!astar&&<Box><Stack direction="row" sx={{justifyContent:'space-between',mb:1}}><Typography variant="body2">有效样本量</Typography><Typography variant="body2">{ess?.toFixed(1)??'—'}{total?`（共 ${total}）`:''}</Typography></Stack><LinearProgress variant="determinate" value={essRatio??0} color={essRatio!=null&&essRatio<5?'warning':'primary'} sx={{height:4,borderRadius:1}}/>{essRatio!=null&&essRatio<5&&<Typography variant="caption" color="warning.main" sx={{display:'block',mt:1}}>权重集中，当前结果由少量样本主导。</Typography>}</Box>}
    {sac&&<Typography variant="body2" color="text.secondary">SAC 每帧输出速度；图中绿色线条为当前指令的短时预测。</Typography>}
    <Divider/>
    {plan?.config&&<Typography variant="body2">足迹半径 {plan.config.radius.toFixed(2)} m{!sac&&` · 路径余量 ${plan.config.margin.toFixed(2)} m`}</Typography>}
    {!astar&&plan?.reason==='obstacle_overlaps_current_footprint'&&<Typography variant="body2" color="warning.main">当前车体足迹已覆盖障碍格，本轮尚未进入 MPPI 采样。</Typography>}
    <Typography variant="body2">{plan?.control_link?.state==='online'?(response?'浏览器导航接口在线':'原生导航接口在线'):plan?.control_link?.state==='failed'?'导航接口故障':'等待电控导航接口'}</Typography>
    {plan?.fallback_state&&<Typography variant="body2">{astarStates[plan.fallback_state]??plan.fallback_state}</Typography>}
    {plan?.fallback_reason&&<Typography variant="caption" color="text.secondary">触发原因：{reasons[plan.fallback_reason]??plan.fallback_reason}</Typography>}
    <Typography variant="caption" color="text.secondary">{sac?'实线表示车体足迹；SAC 不使用 MPPI 的路径余量与代价权重。':'实线表示车体足迹，虚线表示路径期望间距。'}</Typography>
    <Typography variant="caption" color="text.secondary">配置版本 {plan?.config_revision??'—'} · 观测帧 {snapshot?.sequence??'—'}</Typography>
    <Stack spacing={1}>{[['#555e6a','里程计历史'],['#4264b0',sac?'给定路线与当前路点':'给定路线与临时点'],['#16836b',astar?'A* 局部导航路径':'最终选中预测轨迹'],['rgba(46,125,100,.5)','候选采样（非执行轨迹）'],['rgba(179,38,30,.5)','不安全采样']].filter((_,i)=>!astar||i<3).map(([color,label])=><Stack key={label} direction="row" spacing={1} sx={{alignItems:'center'}}><Box sx={{width:20,height:3,bgcolor:color}}/><Typography variant="body2">{label}</Typography></Stack>)}</Stack>
   </Stack>}
  </Box>
 </Box>;
}
