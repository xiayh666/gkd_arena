import {PropertyTextField as TextField} from '../ui/InspectorContext';
import PropertySection from '../ui/PropertySection';
import {Link,Checkbox,FormControlLabel,MenuItem,Stack,Typography} from '@mui/material';
import type {Definition,ProgramSpec} from '../api';
export const purposes={control:'电控',vision:'视觉',navigation:'导航',other:'其他'};
export default function ProgramProperties({program:p,programs,definition,disabled,onChange,onVisit}:{program:ProgramSpec;programs:ProgramSpec[];definition:Definition;disabled:boolean;onChange:(program:ProgramSpec)=>void;onVisit:(id:string)=>void}){
 const patch=(value:Partial<ProgramSpec>)=>onChange({...p,...value});
 return <Stack spacing={3}>
  <Typography variant="h6">{p.id}</Typography>
  <PropertySection title="启动配置">
  <TextField select size="small" label="用途" value={p.purpose} disabled={disabled} onChange={e=>patch({purpose:e.target.value as ProgramSpec['purpose']})}>{Object.entries(purposes).map(([id,label])=><MenuItem key={id} value={id}>{label}</MenuItem>)}</TextField>
  <TextField select size="small" label="运行环境" value={p.execution.kind} disabled={disabled} onChange={e=>patch({execution:e.target.value==='native'?{kind:'native'}:{kind:'docker_image',image:''},native_launch:undefined})}>
   <MenuItem value="native">本机程序</MenuItem><MenuItem value="docker_image">Docker 镜像</MenuItem>
  </TextField>
  {p.execution.kind==='docker_image'&&<TextField size="small" label="本机镜像" placeholder="osrf/ros:jazzy-desktop-full" value={p.execution.image} disabled={disabled} onChange={e=>patch({execution:{kind:'docker_image',image:e.target.value}})}/>}
  <TextField select size="small" label="启动方式" value={p.native_launch?'host':p.command===null?'source':'command'} disabled={disabled} onChange={e=>patch(e.target.value==='host'?{native_launch:{executable:'',configuration:null,arguments:[]},command:null}:e.target.value==='source'?{native_launch:undefined,command:null}:{native_launch:undefined,command:['']})}>
   <MenuItem value="source">继承已有配置</MenuItem>
   {p.execution.kind==='native'&&<MenuItem value="host">本机文件</MenuItem>}
   <MenuItem value="command">自定义命令</MenuItem>
  </TextField>
  {p.native_launch?<>
   <TextField size="small" label="程序文件" value={p.native_launch.executable} disabled={disabled} onChange={e=>patch({native_launch:{...p.native_launch!,executable:e.target.value}})}/>
   <TextField size="small" label="配置文件" value={p.native_launch.configuration||''} disabled={disabled} onChange={e=>patch({native_launch:{...p.native_launch!,configuration:e.target.value||null}})}/>
   <TextField size="small" multiline minRows={2} label="附加参数" value={p.native_launch.arguments.join('\n')} disabled={disabled} onChange={e=>patch({native_launch:{...p.native_launch!,arguments:e.target.value?e.target.value.split('\n'):[]}})}/>
  </>:p.command===null?<TextField size="small" label="启动入口" value="源配置" slotProps={{input:{readOnly:true}}}/>:<>
   <TextField size="small" label="可执行文件" value={p.command[0]||''} disabled={disabled} onChange={e=>patch({command:[e.target.value,...p.command!.slice(1)]})}/>
   <TextField size="small" multiline minRows={3} label="启动参数" value={p.command.slice(1).join('\n')} disabled={disabled} onChange={e=>patch({command:[p.command![0],...(e.target.value===''?[]:e.target.value.split('\n'))]})}/>
  </>}
  </PropertySection>
  <PropertySection title="依赖与接口">
  <TextField select size="small" label="依赖程序" value={p.depends_on} disabled={disabled} slotProps={{select:{multiple:true}}} onChange={e=>patch({depends_on:typeof e.target.value==='string'?e.target.value.split(','):e.target.value})}>{programs.filter(other=>other.id!==p.id).map(other=><MenuItem key={other.id} value={other.id}>{other.id}</MenuItem>)}</TextField>
  {!!p.depends_on.length&&<Stack direction="row" sx={{flexWrap:'wrap',gap:1}}>{p.depends_on.map(id=><Link component="button" key={id} onClick={()=>onVisit(id)}>{id}</Link>)}</Stack>}
  <TextField select size="small" label="使用接口" value={p.interfaces} disabled={disabled} slotProps={{select:{multiple:true}}} onChange={e=>patch({interfaces:typeof e.target.value==='string'?e.target.value.split(','):e.target.value})}>{[...definition.can_buses,...definition.serial_ports,...(definition.interfaces?.network.map(n=>n.name)||[])].map(id=><MenuItem key={id} value={id}>{id}</MenuItem>)}</TextField>
  </PropertySection>
  <PropertySection title="就绪与恢复">
  <TextField select size="small" label="就绪条件" value={p.ready_file===null?'process':'file'} disabled={disabled} onChange={e=>patch({ready_file:e.target.value==='file'?'/work/'+p.id+'.ready':null})}><MenuItem value="process">进程存活</MenuItem><MenuItem value="file">就绪文件</MenuItem></TextField>
  {p.ready_file!==null&&<TextField size="small" label="就绪文件路径" value={p.ready_file} disabled={disabled} onChange={e=>patch({ready_file:e.target.value})}/>}
  <TextField size="small" type="number" label="启动超时（毫秒）" value={p.startup_timeout_ms} disabled={disabled} onChange={e=>patch({startup_timeout_ms:Number(e.target.value)})} slotProps={{htmlInput:{min:1,max:60000}}}/>
  <FormControlLabel control={<Checkbox checked={p.critical} disabled={disabled} onChange={(_,critical)=>patch({critical})}/>} label="关键程序"/>
  <FormControlLabel control={<Checkbox checked={p.restart.mode==='on_failure'} disabled={disabled} onChange={(_,enabled)=>patch({restart:enabled?{mode:'on_failure',max_retries:3,backoff_ms:1000}:{mode:'never'}})}/>} label="失败后重启"/>
  {p.restart.mode==='on_failure'&&<>
   <TextField size="small" type="number" label="最多重试次数" value={p.restart.max_retries} disabled={disabled} onChange={e=>patch({restart:{mode:'on_failure',max_retries:Number(e.target.value),backoff_ms:p.restart.mode==='on_failure'?p.restart.backoff_ms:1000}})}/>
   <TextField size="small" type="number" label="重试间隔（毫秒）" value={p.restart.backoff_ms} disabled={disabled} onChange={e=>patch({restart:{mode:'on_failure',max_retries:p.restart.mode==='on_failure'?p.restart.max_retries:3,backoff_ms:Number(e.target.value)}})}/>
  </>}
 </PropertySection>
 </Stack>;
}
