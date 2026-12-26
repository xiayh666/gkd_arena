import {offlineEditor} from '../simulation/engine';
import type {SimResponse} from '../simulation/runtime';
import {workspaceResponse} from '../downloads/workspace';
import {lazy,Suspense,useEffect,useMemo,useRef,useState} from 'react';
import {Box,Chip,Checkbox,FormControlLabel,IconButton,Menu,MenuItem,Select,Stack,ToggleButton,ToggleButtonGroup,Typography} from '@mui/material';
import {Box as Cube,Grid2X2,Columns2,MoreVertical,Sparkles,Download} from 'lucide-react';
import type {Robot} from '../api';
import NavigationMap from './NavigationMap';
import NavigationRouteControls from './NavigationRouteControls';
import {denoisePair,previewInflation,type NavigationResult} from './navigation-view';
import type {MppiConfig} from './navigation-tuning';
const NavigationCloud=lazy(()=>import('./NavigationCloud'));
export default function NavigationView({robots,sceneId,active=true,embedded=false,response,denoise=true,paused=false,openExperiment}:{openExperiment?:()=>void;response?:SimResponse;paused?:boolean;denoise?:boolean;robots:Robot[];sceneId:string;active?:boolean;embedded?:boolean}){
 const candidates=robots.filter(r=>r.programs.some(p=>p.id==='navigation'));
 const [showRemoved,setShowRemoved]=useState(true);
 const canvasArea=useRef<HTMLDivElement>(null);
 const [showChart,setShowChart]=useState(false);
 const [showInflation,setShowInflation]=useState(true);
 const [previewConfig,setPreviewConfig]=useState<MppiConfig|null>(null);
 const [menu,setMenu]=useState<HTMLElement|null>(null);
 const [editing,setEditing]=useState(false),[draft,setDraft]=useState<{key:string;route:[number,number][]}>({key:'',route:[]});
 const [selected,setSelected]=useState(''),[mode,setMode]=useState(denoise?'denoise':'map'),[result,setResult]=useState<{key:string;value:NavigationResult}|null>(null);
 const robot=candidates.some(r=>r.instance_id===selected)?selected:candidates[0]?.instance_id||'',key=sceneId+':'+robot;
 const saveCanvas=()=>{const canvas=canvasArea.current?.querySelector('canvas');if(!canvas)return;canvas.toBlob(blob=>{if(!blob)return;const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`navigation-${robot}-${new Date().toISOString().replace(/[:.]/g,'-')}.png`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);},'image/png');};
 useEffect(()=>{let route:[number,number][]=[];try{const value=JSON.parse(localStorage.getItem('arena.navigation.route.'+key)||'[]');if(Array.isArray(value)&&value.length<=256&&value.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)))route=value;}catch{}setDraft({key,route});setEditing(false);},[key]);
 const route=draft.key===key?draft.route:[];
 const setRoute=(route:[number,number][])=>{setDraft({key,route});try{localStorage.setItem('arena.navigation.route.'+key,JSON.stringify(route));}catch{}};
 useEffect(()=>{
  if(!robot||!active){setResult(null);return;}let cancelled=false,timer:ReturnType<typeof setTimeout>,inflight:AbortController|null=null;
  async function poll(){
   let deadline:ReturnType<typeof setTimeout>|undefined;
   try{if(!document.hidden){inflight=new AbortController();const request=inflight;deadline=setTimeout(()=>request.abort(),1500);const reply=await (response??workspaceResponse)('/api/v1/robots/'+encodeURIComponent(robot)+'/navigation',{cache:'no-store',signal:request.signal});if(!reply.ok)throw Error('navigation unavailable');const value:NavigationResult=await reply.json();if(!cancelled)setResult({key,value});}}
   catch{if(!cancelled)setResult(null);}
   finally{clearTimeout(deadline);inflight=null;}
   if(!cancelled)timer=setTimeout(poll,100);
  }void poll();return()=>{cancelled=true;inflight?.abort();clearTimeout(timer);};
 },[key,robot,active,response]);
 const value=result?.key===key?result.value:null,snapshot=value?.available?value.snapshot:null;
 const actualCost=snapshot?.planning?.inflation_cost_grid??null;
 const previewCost=useMemo(()=>showInflation&&!actualCost?previewInflation(snapshot,previewConfig):null,[showInflation,actualCost,snapshot,previewConfig]);
 const pair=denoisePair(snapshot);
 const tracking=snapshot?.state==='tracking',state=tracking?'跟踪中':snapshot?.state==='initializing'?'初始化中':snapshot?.state==='insufficient_matches'?'匹配不足':'等待数据';
 return <Stack sx={{height:'100%',minHeight:0,containerType:'inline-size',containerName:'navigation'}} aria-label="导航视图">
  <Stack direction="row" spacing={1} sx={{px:1.5,py:1,borderBottom:1,borderColor:'divider',alignItems:'center',overflowX:'auto',flexShrink:0,bgcolor:'background.paper'}}>
   {!embedded&&<Select size="small" value={robot} displayEmpty onChange={e=>setSelected(e.target.value)} inputProps={{'aria-label':'导航机器人'}} sx={{minWidth:130}}>
    {!robot&&<MenuItem value="">无导航机器人</MenuItem>}{candidates.map(r=><MenuItem key={r.instance_id} value={r.instance_id}>{r.instance_id}</MenuItem>)}
   </Select>}
   <ToggleButtonGroup exclusive size="small" value={mode} onChange={(_,v)=>{if(v)setMode(v);}} aria-label="导航显示模式" sx={{whiteSpace:'nowrap','& .MuiToggleButton-root':{px:1.25,gap:.75}}}>
    <ToggleButton value="map" aria-label="栅格"><Grid2X2 size={16}/>雷达观测</ToggleButton>{denoise&&<ToggleButton value="denoise" aria-label="去噪"><Sparkles size={16}/>去噪</ToggleButton>}{denoise&&<ToggleButton value="compare" aria-label="降噪对照"><Columns2 size={16}/>对照</ToggleButton>}<ToggleButton value="support" aria-label="地面支撑"><Grid2X2 size={16}/>地面</ToggleButton><ToggleButton value="cloud" aria-label="点云"><Cube size={16}/>点云</ToggleButton>
   </ToggleButtonGroup><Box sx={{flex:1}}/><Chip size="small" label={state} color={tracking?'primary':'default'} variant="outlined"/>
   <FormControlLabel control={<Checkbox size="small" checked={showChart} onChange={e=>setShowChart(e.target.checked)}/>} label={<Typography variant="caption">展开网格</Typography>}/><FormControlLabel control={<Checkbox size="small" checked={showInflation} onChange={e=>setShowInflation(e.target.checked)}/>} label={<Typography variant="caption">膨胀代价</Typography>}/><IconButton size="small" aria-label="保存导航画布图片" title="保存导航画布图片" onClick={saveCanvas} disabled={mode==='cloud'||!snapshot}><Download size={18}/></IconButton>   {!offlineEditor&&<IconButton size="small" aria-label="导航视图菜单" onClick={e=>setMenu(e.currentTarget)}><MoreVertical size={18}/></IconButton>}
   <Menu anchorEl={menu} open={!!menu} onClose={()=>setMenu(null)}>{openExperiment?<MenuItem onClick={()=>{setMenu(null);openExperiment();}}>离线去噪实验</MenuItem>:<MenuItem component="a" href="/experiments/obstacles">离线去噪实验</MenuItem>}</Menu>
  </Stack>
  <Box sx={{display:'grid',gridTemplateColumns:'minmax(0,1fr) 340px',flex:1,minHeight:0,'@container navigation (max-width: 720px)':{gridTemplateColumns:'minmax(0,1fr)',gridTemplateRows:'minmax(160px,1fr) minmax(180px,.8fr)'}}}>
   <Stack sx={{minWidth:0,minHeight:0}}>
    {(mode==='compare'||mode==='denoise')&&<Stack spacing={.5} sx={{px:1.5,py:1,borderBottom:1,borderColor:'divider'}} aria-label="在线去噪状态">
     <Stack direction="row" sx={{alignItems:'center',flexWrap:'wrap',gap:1}}>
      <Chip size="small" variant="outlined" color={pair?'primary':'default'} label={pair?'模型在线':'去噪等待中'}/>
      {pair?<><Typography variant="caption">对照帧 #{pair.sequence} · {(pair.time_ns/1e9).toFixed(2)} s</Typography><Typography variant="caption">命中 {pair.raw_hit_cells} → 保留 {pair.kept_hit_cells} · 撤销 {pair.removed_cells} 格</Typography></>:<Typography variant="caption" color="text.secondary">{snapshot?.denoise?.state==='unavailable'?'当前帧推理不可用，原始栅格仍可查看':'等待当前会话的模型结果'}</Typography>}
      <FormControlLabel sx={{ml:'auto',mr:0}} control={<Checkbox size="small" checked={showRemoved} onChange={e=>setShowRemoved(e.target.checked)}/>} label={<Typography variant="caption">标记撤销格</Typography>}/>
     </Stack>
     {pair&&<Typography variant="caption" color="text.secondary">模型 D2 · {pair.model_sha256.slice(0,8)} · 阈值 {pair.threshold.toFixed(2)} · 特征 {pair.timings_ms.features.toFixed(1)} ms · 模型 {pair.timings_ms.network.toFixed(1)} ms · 总计 {pair.timings_ms.total.toFixed(1)} ms · 三维证据 {pair.evidence_points} 点</Typography>}
    </Stack>}
    {mode==='compare'&&<Stack direction="row" sx={{borderBottom:1,borderColor:'divider',py:.75}}><Typography variant="subtitle2" sx={{width:'50%',textAlign:'center'}}>原始栅格</Typography><Typography variant="subtitle2" sx={{width:'50%',textAlign:'center'}}>模型去噪</Typography></Stack>}
    <Box ref={canvasArea} sx={{position:'relative',flex:1,minHeight:100,overflow:'hidden',bgcolor:'#fff'}}>
     {mode!=='cloud'?<NavigationMap snapshot={snapshot} showChart={showChart} showInflation={showInflation} previewCost={previewCost} route={route} editing={editing} onPlace={point=>{if(route.length<256)setRoute([...route,point]);}} presentation={mode==='support'?'support':mode==='compare'?'compare':mode==='denoise'?'denoise':'raw'} showRemoved={showRemoved} identity={key+':'+(value?.runtime_generation||'')+':'+(snapshot?.source_epoch??0)+':'+(snapshot?.resets??0)}/>:<Suspense fallback={null}><NavigationCloud snapshot={snapshot} identity={key+':'+(value?.runtime_generation||'')}/></Suspense>}
     {!tracking&&<Box sx={{position:'absolute',inset:0,display:'grid',placeItems:'center',pointerEvents:'none',p:2}}><Typography color="text.secondary" variant="body2">{robot?'等待机器人输出有效导航数据':'为场景机器人启用导航程序'}</Typography></Box>}
    </Box>
    <Stack direction="row" sx={{px:1.5,py:.75,borderTop:1,borderColor:'divider',flexWrap:'wrap',gap:1.5,bgcolor:'background.paper'}}>
     <Typography variant="caption" color="text.secondary">{mode==='cloud'?'局部观测点云':mode==='support'?'白色为支撑证据 · 灰色为未知':snapshot?.current_obstacle_grid?'当前扫描回波 · 白色非自由证明':'历史命中 · 白色为无命中'}</Typography>
     {tracking&&snapshot?.returns!=null&&<Typography variant="caption" color="text.secondary">MID360 · {snapshot.returns.toLocaleString()} 点</Typography>}
     {snapshot?.grid&&tracking&&<Typography variant="caption" color="text.secondary">栅格 {snapshot.grid.resolution} m</Typography>}
     {showInflation&&<Typography variant="caption" color="text.secondary">{actualCost||previewCost?`膨胀代价（${actualCost?'规划使用':'当前参数预览'}）：黄低 → 红高 · 深红为足迹碰撞 · 色阶对数显示（≥100同色）`:'膨胀代价：等待有效障碍观测'}</Typography>}
     {snapshot?.planning?.compute_ms!=null&&<Typography variant="caption" color="text.secondary">{snapshot.planning.sampling==='sac_mecanum_pretrained'?`SAC ${snapshot.planning.compute_ms.toFixed(1)} ms`:snapshot.planning.controller==='astar'||snapshot.planning.sampling==='astar_tracking'?`A* ${snapshot.planning.compute_ms.toFixed(1)} ms`:`MPPI ${snapshot.planning.compute_ms.toFixed(1)} ms · ESS ${snapshot.planning.effective_samples?.toFixed(1)??'—'}`}</Typography>}
     {(mode==='compare'||mode==='denoise')&&<Typography variant="caption" color="text.secondary">橙色撤销格仍为未确认区域</Typography>}
    </Stack>
   </Stack>
   <Box sx={{minHeight:0,minWidth:0,borderLeft:1,borderColor:'divider','@container navigation (max-width: 720px)':{borderLeft:0,borderTop:1,borderColor:'divider'}}}>
    <NavigationRouteControls key={key} response={response} paused={paused} robot={robot} value={value} route={route} setRoute={setRoute} editing={editing} setEditing={setEditing} storageKey={sceneId} onPreviewConfig={setPreviewConfig}/>
   </Box>
  </Box>
 </Stack>;
}
