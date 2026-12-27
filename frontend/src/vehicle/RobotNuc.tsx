import {useState} from 'react';
import {Alert,IconButton,MenuItem,Stack,TextField,Tooltip,Typography} from '@mui/material';
import {Cable,Pencil,Plus} from 'lucide-react';
import PropertySection from '../ui/PropertySection';
import NucIllustration from './NucIllustration';
import type {Nuc} from './registry';
import {useDevices} from './useDevices';
import NucDialog from './NucDialog';
import ChannelCheck from './ChannelCheck';
import {AgentUpdate} from './AgentUpdatePanel';
import ProgramManagerPanel from './ProgramManager';

// The binding follows the robot definition and version, independent of the
// selected project, active scene, and any read-only PROTO currently on screen.
export function useRobotNuc(robot:string,active=true){
  const registry=useDevices(active,[robot]);
  const {devices,scope,loading,error,bindingError:problem}=registry;
  const [dialog,setDialog]=useState<{key:string;device:Nuc|null}>();
  const key=JSON.stringify([scope,robot]);
  const editing=dialog?.key===key?dialog.device:undefined;
  const edit=(device?:Nuc|null)=>setDialog(device===undefined?undefined:{key,device});
  if(!active)return {detail:undefined,properties:null};
  const selected=registry.bindings.get(robot);
  const current=devices.find(d=>d.id===selected);
  const choose=(value:string)=>registry.bind(robot,value);
  const detail=current?.name??(loading?'读取中…':error?'读取失败':selected?'设备已移除':'未挂载');
  const properties=<Stack spacing={1.75} className="motion-content" sx={{
    '& .MuiButton-root':{borderRadius:'8px',minHeight:32,px:1.25,boxShadow:'none'},
    '& .MuiButton-text':{minWidth:0,px:.75},'& .MuiAlert-root':{borderRadius:'8px',fontSize:13,py:.25},
    '& .MuiOutlinedInput-root':{borderRadius:'8px',fontSize:14},
    '& .MuiTypography-body2':{fontSize:13},'& .MuiTypography-caption':{lineHeight:1.6},
  }}>
    <Stack direction="row" sx={{alignItems:'center',gap:1}}>
      <NucIllustration small/>
      <Typography component="h2" sx={{flex:1,fontSize:16,fontWeight:600}}>车载 NUC</Typography>
      {current&&<Tooltip title="编辑 NUC"><IconButton size="small" aria-label="编辑 NUC" onClick={()=>edit(current)}><Pencil size={16}/></IconButton></Tooltip>}
      <Tooltip title="添加 NUC"><span><IconButton size="small" color="primary" aria-label="添加 NUC"
        disabled={loading||!!error} onClick={()=>edit(null)}><Plus size={19}/></IconButton></span></Tooltip>
    </Stack>
    <TextField select size="small" fullWidth label="绑定设备" value={current?.id||''} disabled={loading||!!error}
      sx={{minWidth:0}} slotProps={{select:{displayEmpty:true},inputLabel:{shrink:true}}} onChange={e=>choose(e.target.value)}>
      <MenuItem value="">{loading?'读取中…':'未挂载'}</MenuItem>
      {devices.map(d=><MenuItem key={d.id} value={d.id}>{d.name}</MenuItem>)}
    </TextField>
    {!loading&&!error&&selected&&!current&&<Alert severity="warning">原设备已移除，请重新选择。</Alert>}
    {(problem||error)&&<Alert severity="error">{problem||error}</Alert>}
    {editing!==undefined&&<NucDialog key={key} registry={registry} device={editing??undefined} onClose={()=>edit(undefined)}
      onSaved={d=>{choose(d.id);edit(undefined);}}/>}
    {current?<ChannelCheck key={current.revision} address={current}>
      {(action,status)=><PropertySection title="连接信息" icon={<Cable size={16}/>} action={action}>
        <Stack spacing={.75} sx={{'& > div':{display:'grid',gridTemplateColumns:'84px minmax(0,1fr)',gap:1,fontSize:13,
          overflowWrap:'anywhere',userSelect:'text'},'& span':{color:'text.secondary'}}}>
          <div><span>Agent 地址</span>{current.host}:{current.port}</div>
          <div><span>SSH 用户名</span>{current.user}</div>
        </Stack>
        {status}
      </PropertySection>}
    </ChannelCheck>:!loading&&!error&&!selected&&<Typography variant="body2" sx={{color:'text.secondary'}}>
      {devices.length?'选择设备后会绑定到当前机器人版本。':'点击右上角的加号添加 NUC，并绑定到当前机器人版本。'}
    </Typography>}
    {current&&<AgentUpdate key={JSON.stringify([scope,robot,current.id,current.revision])} scope={scope} device={current}/>}
    {current&&<ProgramManagerPanel key={JSON.stringify([scope,robot,current.id,current.revision,'programs'])} scope={scope} device={current}/>}
  </Stack>;
  return {detail,properties};
}
