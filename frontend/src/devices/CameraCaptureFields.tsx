import {PropertyTextField as TextField} from '../ui/InspectorContext';
import {Box,FormControlLabel,MenuItem,Switch,Typography} from '@mui/material';
import type {ComponentEntry,Definition} from '../api';
type Camera=NonNullable<ComponentEntry['camera']>;
const defaultMount={parent:'',translation_m:[0,0,0] as [number,number,number],rotation:[0,0,1,0] as [number,number,number,number]};
export default function CameraCaptureFields({camera,onChange,definition,disabled=false}:{camera:Camera;onChange:(camera:Camera)=>void;definition:Definition;disabled?:boolean}){
 const mount=camera.mount||defaultMount;
 return <>
  <FormControlLabel label="启用仿真采集" control={<Switch checked={!!camera.enabled} disabled={disabled} onChange={(_,enabled)=>onChange({...camera,enabled,mount})}/>}/>
  {camera.enabled&&<>
   <TextField select size="small" label="安装节点" value={mount.parent} disabled={disabled} onChange={e=>onChange({...camera,mount:{...mount,parent:e.target.value}})}>
    <MenuItem value="">机器人本体</MenuItem>{Array.from(new Set([...(definition.camera_mounts||[]),...(mount.parent?[mount.parent]:[])])).map(parent=><MenuItem key={parent} value={parent}>{parent}</MenuItem>)}
   </TextField>
   <Typography variant="body2" color="text.secondary">安装节点的局部坐标，镜头朝向局部 X 正方向。</Typography>
   <Box sx={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:1}}>
    {(['X','Y','Z'] as const).map((axis,i)=><TextField key={axis} size="small" type="number" label={axis+'（m）'} value={mount.translation_m[i]} disabled={disabled} onChange={e=>{const translation_m=[...mount.translation_m] as typeof mount.translation_m;translation_m[i]=Number(e.target.value);onChange({...camera,mount:{...mount,translation_m}});}}/>)}
   </Box>
   <Box sx={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:1}}>
    {['轴 X','轴 Y','轴 Z','角度（rad）'].map((axis,i)=><TextField key={axis} size="small" type="number" label={axis} value={mount.rotation[i]} disabled={disabled} onChange={e=>{const rotation=[...mount.rotation] as typeof mount.rotation;rotation[i]=Number(e.target.value);onChange({...camera,mount:{...mount,rotation}});}}/>)}
   </Box>
  </>}
 </>;
}
