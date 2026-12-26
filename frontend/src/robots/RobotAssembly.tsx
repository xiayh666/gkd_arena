import * as Effect from 'effect/Effect';
import {exchange} from '../core/http';
import {fromPromise, observe} from '../core/tasks';
import {useTaskSlot} from '../ui/useTaskSlot';
import {resourceTask} from '../downloads/resources';
import {Suspense,useEffect,useState} from 'react';
import {Alert,Box,Button,Dialog,DialogActions,DialogContent,DialogTitle,LinearProgress,MenuItem,Stack,Step,StepLabel,Stepper,TextField,Typography} from '@mui/material';
import {workspaceTask,type Definition,type VisualModel} from '../api';
import {robotKey} from './robot-definition';

import {RobotPreviewModel as Model} from '../downloads/ModelPreview';
type Choice={id:string;drives:number;filename?:string;visual:VisualModel};
export const stages=['命名','选择模型','核对关节','接口','组件','外观','程序'];
export function AssemblySteps({step,review=stages[2]}:{step:number;review?:string}){
 return <Stepper activeStep={step} sx={{minWidth:680,py:2}}>
  {stages.map((label,i)=><Step key={label}><StepLabel>{i===2?review:label}</StepLabel></Step>)}
 </Stepper>;
}

export default function RobotAssembly({robots,onClose,onCreated,busy}:{
 robots:Definition[];onClose:()=>void;onCreated:(id:string,assembly:boolean)=>void;busy:boolean;
}){
 const [step,setStep]=useState(0),[name,setName]=useState(''),[version,setVersion]=useState('1.0.0');
 const [choices,setChoices]=useState<Choice[]>(),[selected,setSelected]=useState<Choice>();
 const [working,setWorking]=useState(false),[error,setError]=useState(''),[loadError,setLoadError]=useState('');
 const [stl,setStl]=useState<File>();
 const [unit,setUnit]=useState('mm'),[uploading,setUploading]=useState(false);
 const [part,setPart]=useState(''),[library,setLibrary]=useState(false);
 const inspect=selected?.visual.cad_format?'核对部件':'核对关节';
 const uploadSlot = useTaskSlot(), creation = useTaskSlot();
 async function upload(file:File,scale=unit){
  if(uploading||working)return;
  setError('');setSelected(undefined);setPart('');
  const ext=file.name.split('.').pop()?.toLowerCase();
  if(!ext||!['stl','step','stp'].includes(ext)){setError('请选择 STL、STEP 或 STP 文件');return;}
  if(!file.size||file.size>320*1024*1024){setError('请选择非空且不超过 320 MB 的文件');return;}
  setStl(ext==='stl'?file:undefined);
  setUploading(true);
  const path = ext === 'stl' ? 'stl/' + scale : 'step/mm';
  const request = resourceTask('/api/v1/robot-models/upload/' + path, {
   method:'POST', body:file, headers:{'Content-Type':'application/octet-stream'},
  });
  const model = Effect.flatMap(request, response => fromPromise<Choice>(async () => {
   if (response.status === 413) throw Error('模型超过上传限制');
   const data = await response.json();
   if (!response.ok) throw Error(data.message || '上传失败');
   return {...data, filename:file.name};
  }));
  await uploadSlot.start(model, {
   success(data) { setSelected(data); setLibrary(false); },
   failure: error => setError(String(error)),
   settled: () => setUploading(false),
  });
 }
 const id=name+':'+version;
 const duplicate=robots.some(r=>robotKey(r)===id);
 const valid=/^[a-zA-Z0-9_-]{1,48}$/.test(name)&&/^[a-zA-Z0-9_.-]{1,16}$/.test(version)&&!duplicate;
 useEffect(()=>{
  if(step!==1||!library||choices)return;
  setLoadError('');
  return observe(workspaceTask(exchange<Choice[]>('robot-models')), {
   success(items) {
    if (Array.isArray(items)) setChoices(items);
    else setLoadError('请更新 Arena 服务');
   },
   failure: error => setLoadError(String(error)),
  });
 },[step,choices,library]);
 async function create(model?:Choice){
  setWorking(true);setError('');
  const body = {name, version, ...(model ? {model:model.id} : {})};
  await creation.start(workspaceTask(exchange('robots', 'POST', {body})), {
   success: () => onCreated(id, !!model),
   failure(error) { setError(String(error)); setWorking(false); },
  });
 }
 return <Dialog open fullWidth maxWidth="md" onClose={()=>{if(!working&&!uploading)onClose();}}>
  <DialogTitle>新建机器人{step>0?' · '+id:''}</DialogTitle>
  <DialogContent dividers sx={{minHeight:420}}>
   <Box sx={{overflowX:'auto'}}><AssemblySteps step={step} review={inspect}/></Box>
   {step===0?<Stack spacing={2.5} sx={{maxWidth:490,mx:'auto',mt:4}}>
    <Typography variant="h6">给机器人命名</Typography>
    <TextField autoFocus label="机器人名称" value={name} onChange={e=>setName(e.target.value)}
     error={duplicate||!!name&&!/^[a-zA-Z0-9_-]{1,48}$/.test(name)} helperText={duplicate?'该名称和版本已存在':'支持英文、数字、下划线和短横线，最多 48 个字符'}/>
    <TextField label="版本" value={version} onChange={e=>setVersion(e.target.value)} error={!/^[a-zA-Z0-9_.-]{1,16}$/.test(version)}/>
   </Stack>:<Box sx={{display:'grid',gridTemplateColumns:{xs:'1fr',sm:'1fr 1fr'},gap:2,mt:2}}>
    <Stack spacing={1} sx={{maxHeight:340,overflow:'auto'}}>
     {step===1?<>
      <Button component="label" disabled={uploading||working} variant="outlined"
       sx={{minHeight:96,borderStyle:'dashed',display:'flex',flexDirection:'column',gap:.5,textTransform:'none'}}
       onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();const file=e.dataTransfer.files[0];if(file)void upload(file);}}>
       {uploading?'正在上传并生成三维预览…':'上传 3D 模型或拖放到这里'}
       <Typography variant="caption">STL · STEP · STP　最大 320 MB</Typography>
       <input hidden aria-label="上传 3D 模型" type="file" accept=".stl,.step,.stp" onChange={e=>{
        const file=e.target.files?.[0];e.target.value='';if(file)void upload(file);
       }}/>
      </Button>
      {uploading&&<LinearProgress/>}
      {selected?.filename&&<Typography sx={{overflowWrap:'anywhere'}}>{selected.filename}</Typography>}
      <TextField select size="small" label="STL 原始单位" value={unit} disabled={uploading} sx={{mt:1}}
       onChange={e=>{setUnit(e.target.value);if(stl)void upload(stl,e.target.value);}}>
       <MenuItem value="mm">毫米</MenuItem><MenuItem value="cm">厘米</MenuItem><MenuItem value="m">米</MenuItem>
      </TextField>
      <Typography variant="caption">STEP 自动读取文件单位。上传后模型保存在本机模型库。</Typography>
      <Button disabled={uploading} onClick={()=>setLibrary(!library)}>{library?'收起':'或从已有模型中选择'}</Button>
      {library&&(loadError?<Alert severity="error">{loadError}</Alert>:!choices?<LinearProgress/>:!choices.length?<Alert severity="info">没有已生成预览的模型</Alert>:choices.map(c=>
       <Button key={c.id} disabled={working} variant={selected?.id===c.id?'contained':'outlined'} sx={{justifyContent:'flex-start',textAlign:'left',textTransform:'none',overflowWrap:'anywhere'}} onClick={()=>{setStl(undefined);setSelected(c);setError('');setPart('');}}>{c.visual.cad_format?c.visual.cad_format.toUpperCase()+' · '+c.visual.nodes.length+' 个部件 · '+c.id.split('/')[1].slice(0,8):c.id+' · '+c.drives+' 轴'}</Button>))}
     </>:<>
      <Typography sx={{overflowWrap:'anywhere'}}>{selected?.filename||selected?.visual.cad_format?.toUpperCase()||selected?.id}</Typography>
      {selected?.visual.cad_format?<><Alert severity="info">当前为静态装配体，尚未定义运动关节。可以保存草稿并配置外观和接口。</Alert>
       {selected.visual.nodes.map((node,i)=><Button key={node} variant={part===node?'contained':'outlined'} onClick={()=>setPart(part===node?'':node)}>部件 {i+1}</Button>)}
      </>:
      <Typography variant="body2">驱动轴 {selected?.drives} 个，配置电机时可直接绑定。</Typography>}
      {selected?.visual.hinges?.map(h=><Box key={h.name} sx={{borderBottom:1,borderColor:'divider',py:.75}}>
       <Typography variant="body2">{h.name} · {h.passive?'被动':'驱动'}</Typography>
       <Typography variant="caption" color="text.secondary">轴向 {h.axis.map(x=>+x.toFixed(3)).join(' / ')}　锚点 {h.anchor.map(x=>+(1000*x).toFixed(1)).join(' / ')} mm</Typography>
      </Box>)}
     </>}
    </Stack>
    <Box sx={{height:340,position:'relative',overflow:'hidden',borderRadius:2,bgcolor:'action.hover'}}>
     {selected?<Suspense fallback={<LinearProgress/>}><Model compact selectedParts={part?[part+'_visual']:[]} key={selected.id} name={name} modelKey={selected.id} visual={selected.visual}/></Suspense>:<Typography sx={{p:3}} color="text.secondary">上传模型后在这里查看三维预览</Typography>}
    </Box>
   </Box>}
   {step>0&&selected?.visual.size_m&&<Typography align="right" variant="body2" sx={{mt:1}}>
    {selected.visual.nodes.length} 个部件 · {selected.visual.triangles.toLocaleString()} 个三角面 · {selected.visual.size_m.map(v=>+(v*1000).toFixed(2)).join(' × ')} mm
   </Typography>}
   {error&&<Alert severity="error">{error}</Alert>}
  </DialogContent>
  <DialogActions>
   <Button disabled={working||uploading} onClick={onClose}>取消</Button>
   {step===0&&<Button disabled={!valid||busy||working} onClick={()=>void create()}>仅创建空白草稿</Button>}
   <Box sx={{flex:1}}/>
   {step>0&&<Button disabled={working||uploading} onClick={()=>{setError('');setStep(step-1);}}>上一步</Button>}
   <Button variant="contained" disabled={busy||working||!valid||(step>0&&!selected)}
    onClick={()=>step===2?void create(selected):setStep(step+1)}>{working?'创建中…':step===2?'创建并配置接口':'下一步 · '+(step===1?inspect:stages[step+1])}</Button>
  </DialogActions>
 </Dialog>;
}
