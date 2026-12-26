import {PropertyTextField as TextField} from '../ui/InspectorContext';
import {Box,FormControlLabel,MenuItem,Switch,Typography} from '@mui/material';
import type {ComponentEntry,Definition} from '../api';
type Lidar=NonNullable<ComponentEntry['lidar']>;
export const defaultLidar=():Lidar=>({enabled:false,horizontal_resolution:1024,vertical_resolution:64,max_range_m:40,mount:{parent:'',translation_m:[0,0,0],rotation:[0,0,1,0]}});
export const invalidLidar=(l:Lidar)=>!Number.isInteger(l.horizontal_resolution)||l.horizontal_resolution<128||l.horizontal_resolution>2048||!Number.isInteger(l.vertical_resolution)||l.vertical_resolution<2||l.vertical_resolution>128||l.horizontal_resolution*l.vertical_resolution>131072||l.vertical_resolution>=104*l.horizontal_resolution/360||!Number.isFinite(l.max_range_m)||l.max_range_m<=.1||l.max_range_m>70||!l.mount.translation_m.every(Number.isFinite)||!l.mount.rotation.every(Number.isFinite)||l.mount.rotation.slice(0,3).every(v=>v===0);
export default function LidarFields({lidar:l,onChange,definition,disabled=false}:{lidar:Lidar;onChange:(l:Lidar)=>void;definition:Definition;disabled?:boolean}){
 const mount=l.mount;
 return <>
  <FormControlLabel label="显示雷达外壳" control={<Switch checked={!!l.housing} disabled={disabled} onChange={(_,housing)=>onChange({...l,housing})}/>}/>
  <FormControlLabel label="显示安装支架" control={<Switch checked={!!l.bracket} disabled={disabled} onChange={(_,bracket)=>onChange({...l,bracket})}/>}/>
  <FormControlLabel label="启用仿真采集" control={<Switch checked={l.enabled} disabled={disabled} onChange={(_,enabled)=>onChange({...l,enabled})}/>}/>
  <Typography variant="body2">Livox MID-360 · 360° · −7° 至 52° · 10 Hz</Typography>
  <TextField select size="small" label="安装节点" slotProps={{select:{displayEmpty:true},inputLabel:{shrink:true}}} value={mount.parent} disabled={disabled} onChange={e=>onChange({...l,mount:{...mount,parent:e.target.value}})}>
   <MenuItem value="">机器人本体</MenuItem>{Array.from(new Set([...(definition.camera_mounts||[]),...(mount.parent?[mount.parent]:[])])).map(parent=><MenuItem key={parent} value={parent}>{parent}</MenuItem>)}
  </TextField>
  <TextField type="number" label="量程（m）" value={l.max_range_m} disabled={disabled} error={!Number.isFinite(l.max_range_m)||l.max_range_m<=.1||l.max_range_m>70} onChange={e=>onChange({...l,max_range_m:Number(e.target.value)})}/>
  <Box data-parameter-pair sx={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:2}}>
   <TextField type="number" label="水平采样数" value={l.horizontal_resolution} disabled={disabled} onChange={e=>onChange({...l,horizontal_resolution:Number(e.target.value)})}/>
   <TextField type="number" label="垂直采样层" value={l.vertical_resolution} disabled={disabled} onChange={e=>onChange({...l,vertical_resolution:Number(e.target.value)})}/>
  </Box>
  <Box data-parameter-pair sx={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:1}}>
   {['X','Y','Z'].map((axis,i)=><TextField key={axis} type="number" label={axis+'（m）'} value={mount.translation_m[i]} disabled={disabled} onChange={e=>{const translation_m=[...mount.translation_m] as typeof mount.translation_m;translation_m[i]=Number(e.target.value);onChange({...l,mount:{...mount,translation_m}});}}/>)}
  </Box>
  <Box data-parameter-pair sx={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:2}}>
   {['轴 X','轴 Y','轴 Z','角度（rad）'].map((label,i)=><TextField key={label} type="number" label={label} value={mount.rotation[i]} disabled={disabled} onChange={e=>{const rotation=[...mount.rotation] as typeof mount.rotation;rotation[i]=Number(e.target.value);onChange({...l,mount:{...mount,rotation}});}}/>)}
  </Box>
 </>;
}
