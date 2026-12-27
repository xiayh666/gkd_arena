import {driveJoints,newMotor,suggestJoint} from '../devices/motor-joints';
import {isDamiao, switchMotorModel} from '../devices/damiao';
import {PropertyTextField as TextField} from '../ui/InspectorContext';
import LidarFields,{defaultLidar,invalidLidar} from '../devices/LidarFields';
import CameraCaptureFields from '../devices/CameraCaptureFields';
import {useState} from 'react';
import {Box,Button,Dialog,DialogActions,DialogContent,DialogTitle,MenuItem,Stack,Tab,Tabs,Typography} from '@mui/material';
import {alpha} from '@mui/material/styles';
import {Camera,Video,Boxes,Radar} from 'lucide-react';
import MotorIcon from '../devices/MotorIcon';
import MotorProtocolFields,{invalidMotorProtocol} from '../devices/MotorProtocolFields';
import type {ComponentEntry,Definition,DeviceModel,MotorConfiguration} from '../api';
export const componentKinds={camera:'相机',lidar:'激光雷达',video:'图传',motor:'电机',custom:'自定义组件'};
export function ComponentFields({entry,onChange,definition,models,disabled=false,showTypeSelector=true}:{showTypeSelector?:boolean;entry:ComponentEntry;onChange:(entry:ComponentEntry)=>void;definition:Definition;models:DeviceModel[];disabled?:boolean}){
 const [manualJoint,setManualJoint]=useState(false);
 const motor=entry.motor;
 const model=models.find(item=>item.name===motor?.model);
 const maxId=isDamiao(model) ? Number(model?.parameters.max_id ?? 15) : 255;
 const badId=!!motor&&(!Number.isInteger(motor.id)||motor.id<1||motor.id>maxId);
 const joints=driveJoints(definition);
 const hinge=definition.visual?.hinges?.find(h=>!h.passive&&h.name===motor?.joint);
 const setMotor=(value:Partial<MotorConfiguration>)=>onChange({...entry,motor:{...motor!,...value}});
 return <Stack data-component-fields spacing={1.5}>
  {showTypeSelector&&<TextField select label="组件类型" value={entry.component_type||'custom'} disabled={disabled} onChange={event=>{const type=event.target.value as NonNullable<ComponentEntry['component_type']>;onChange({...entry,component_type:type,lidar:type==='lidar'?defaultLidar():undefined,camera:type==='camera'?{width:1280,height:720,fps:30,fov_deg:90}:undefined,video:type==='video'?{codec:'h264',bitrate_mbps:8}:undefined,motor:type==='motor'?newMotor(definition,models):null});}}>
   {Object.entries(componentKinds).map(([kind,name])=><MenuItem key={kind} value={kind}>{name}</MenuItem>)}
  </TextField>}
  {entry.component_type==='motor'&&motor?<>
   <TextField label="电机标识" value={motor.name} disabled={disabled} onChange={e=>setMotor({name:e.target.value,joint:!showTypeSelector&&!manualJoint?suggestJoint(definition,e.target.value):motor.joint})}/>
   <TextField select label="电机型号" value={motor.model} disabled={disabled} onChange={e=>onChange({...entry,motor:switchMotorModel(motor,e.target.value,models)})}>{models.map(m=><MenuItem key={m.name} value={m.name}>{m.name}</MenuItem>)}</TextField>
   {!showTypeSelector&&<Typography sx={{fontSize:12,fontWeight:700,color:'text.secondary',pt:1.5,pb:0.5,borderTop:1,borderColor:'divider'}}>设备连接</Typography>}
   <Box data-parameter-pair sx={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:2}}>
    <TextField select label="CAN 总线" value={motor.bus} disabled={disabled} onChange={e=>setMotor({bus:e.target.value})}>{definition.can_buses.map(bus=><MenuItem key={bus} value={bus}>{bus}</MenuItem>)}</TextField>
    <TextField type="number" label="设备地址" value={motor.id} disabled={disabled} onChange={e=>setMotor({id:Number(e.target.value)})} slotProps={{htmlInput:{min:1,max:maxId}}} error={badId} helperText={badId?'请输入 1 至 '+maxId+' 的整数':undefined}/>
   </Box>
   {!showTypeSelector&&<Typography sx={{fontSize:12,fontWeight:700,color:'text.secondary',pt:1.5,pb:0.5,borderTop:1,borderColor:'divider'}}>机械映射</Typography>}
   {!motor.joint&&<Typography variant="caption">{joints.length?'有多个候选或已绑定的关节，请选择驱动轴。':'未发现驱动轴，请检查模型中的电机和位置传感器。'}</Typography>}
   {hinge&&<Typography variant="caption">模型转轴 [{hinge.axis.join(', ')}] · 父坐标系锚点 [{hinge.anchor.map(x=>(1000*x).toFixed(1)).join(', ')}] mm</Typography>}
   <TextField select label="关节" value={motor.joint} disabled={disabled} onChange={e=>{setManualJoint(true);setMotor({joint:e.target.value})}}>{joints.map(joint=><MenuItem key={joint} value={joint}>{joint}{definition.motors.some(m=>m.joint===joint&&m.name!==motor.name)?"（已绑定）":""}</MenuItem>)}</TextField>
   <Box data-parameter-pair sx={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:2}}>
    <TextField label="传动比" type="number" value={motor.ratio} disabled={disabled} onChange={e=>setMotor({ratio:Number(e.target.value)})}/>
    <TextField select label="方向" value={motor.direction} disabled={disabled} onChange={e=>setMotor({direction:Number(e.target.value)})}><MenuItem value={1}>正向</MenuItem><MenuItem value={-1}>反向</MenuItem></TextField>
   </Box>
   <TextField label="编码器零偏（弧度）" type="number" value={motor.encoder_offset_rad} disabled={disabled} onChange={e=>setMotor({encoder_offset_rad:Number(e.target.value)})}/>
   <MotorProtocolFields motor={motor} models={models} disabled={disabled} onChange={motor=>onChange({...entry,motor})}/>
  </>:<>
   <TextField label="型号" value={entry.model||''} disabled={disabled} onChange={e=>onChange({...entry,model:e.target.value})}/>
   {entry.component_type==='camera'&&<>
    <CameraCaptureFields camera={{width:1280,height:720,fps:30,fov_deg:90,...entry.camera}} definition={definition} disabled={disabled} onChange={camera=>onChange({...entry,camera})}/>
    {!showTypeSelector&&<Typography sx={{fontSize:12,fontWeight:700,color:'text.secondary',pt:1.5,pb:0.5,borderTop:1,borderColor:'divider'}}>成像参数</Typography>}
    <Box data-parameter-pair sx={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:2}}>{(['width','height'] as const).map((key,i)=><TextField key={key} type="number" label={i?'图像高度（px）':'图像宽度（px）'} value={entry.camera?.[key]??(i?720:1280)} disabled={disabled} onChange={e=>onChange({...entry,camera:{width:1280,height:720,fps:30,fov_deg:90,...entry.camera,[key]:Number(e.target.value)}})}/>)}</Box>
    <Box data-parameter-pair sx={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:2}}>{(['fps','fov_deg'] as const).map((key,i)=><TextField key={key} type="number" label={i?'水平视场角（°）':'采集帧率（fps）'} value={entry.camera?.[key]??(i?90:30)} disabled={disabled} onChange={e=>onChange({...entry,camera:{width:1280,height:720,fps:30,fov_deg:90,...entry.camera,[key]:Number(e.target.value)}})}/>)}</Box>
   </>}
   {entry.component_type==='lidar'&&<LidarFields lidar={entry.lidar||defaultLidar()} onChange={lidar=>onChange({...entry,model:'Livox MID-360',lidar})} definition={definition} disabled={disabled}/>}
   {entry.component_type==='video'&&<>
    {!showTypeSelector&&<Typography sx={{fontSize:12,fontWeight:700,color:'text.secondary',pt:1.5,pb:0.5,borderTop:1,borderColor:'divider'}}>编码参数</Typography>}
    <TextField select label="视频编码" value={entry.video?.codec??'h264'} disabled={disabled} onChange={e=>onChange({...entry,video:{bitrate_mbps:8,...entry.video,codec:e.target.value as 'h264'|'h265'}})}><MenuItem value="h264">H.264</MenuItem><MenuItem value="h265">H.265</MenuItem></TextField>
    <TextField type="number" label="目标码率（Mbps）" value={entry.video?.bitrate_mbps??8} disabled={disabled} onChange={e=>onChange({...entry,video:{codec:'h264',...entry.video,bitrate_mbps:Number(e.target.value)}})}/>
   </>}
   {(!entry.component_type||entry.component_type==='custom')&&<TextField data-wide-field multiline minRows={3} label="组件说明" value={entry.description||''} disabled={disabled} onChange={e=>onChange({...entry,description:e.target.value})}/>}
  </>}

 </Stack>;
}
export default function ComponentDialog({definition,models,onClose,onCreate,names}:{definition:Definition;models:DeviceModel[];onClose:()=>void;onCreate:(entry:ComponentEntry)=>void;names:string[]}){
 const [entry,setEntry]=useState<ComponentEntry>({name:'',kind:'component',component_type:'custom',model:''});
 const [drafts,setDrafts]=useState<Partial<Record<NonNullable<ComponentEntry['component_type']>,ComponentEntry>>>({});
 const type=entry.component_type||'custom';
 const icons={lidar:Radar,camera:Camera,video:Video,motor:MotorIcon,custom:Boxes};
 const changeType=(next:typeof type)=>{setDrafts({...drafts,[type]:entry});setEntry({...drafts[next],name:entry.name,kind:'component',component_type:next,...(!drafts[next]?(next==='motor'?{motor:newMotor(definition,models)}:next==='lidar'?{model:'Livox MID-360',lidar:defaultLidar()}:next==='camera'?{camera:{width:1280,height:720,fps:30,fov_deg:90}}:next==='video'?{video:{codec:'h264' as const,bitrate_mbps:8}}:{}):{})});};
 const motor=entry.motor;
 const camera=entry.camera,video=entry.video;
 const badCamera=camera&&(!Number.isInteger(camera.width)||camera.width<1||camera.width>16384||!Number.isInteger(camera.height)||camera.height<1||camera.height>16384||!Number.isFinite(camera.fps)||camera.fps<=0||camera.fps>1000||!Number.isFinite(camera.fov_deg)||camera.fov_deg<=0||camera.fov_deg>=180||camera.enabled&&(camera.width>1920||camera.height>1080||camera.fps>60||camera.mount?.rotation.slice(0,3).every(v=>v===0)));
 const badVideo=video&&(!Number.isFinite(video.bitrate_mbps)||video.bitrate_mbps<=0||video.bitrate_mbps>1000);
 const invalid=(entry.lidar&&invalidLidar(entry.lidar))||badCamera||badVideo||(entry.description?.length||0)>2048||!entry.name.trim()||entry.name.trim().length>64||names.includes(entry.name.trim())||entry.component_type==='motor'&&(!motor||!/^[-a-zA-Z0-9_]{1,64}$/.test(motor.name)||!motor.model||!motor.bus||!motor.joint||!Number.isInteger(motor.id)||motor.id<1||motor.id>255||!Number.isFinite(motor.ratio)||motor.ratio<=0||!Number.isFinite(motor.encoder_offset_rad)||invalidMotorProtocol(motor,models));
 return <Dialog open onClose={onClose} fullWidth maxWidth={false} aria-labelledby="component-create-title" slotProps={{paper:{sx:{width:760,height:620,maxWidth:'calc(100vw - 48px)',maxHeight:'calc(100dvh - 48px)',display:'flex',borderRadius:'12px',bgcolor:'background.paper',backgroundImage:'none',boxShadow:'0 16px 48px rgba(29,27,32,.18), 0 3px 10px rgba(29,27,32,.10)'}}}}>
  <DialogTitle sx={{px:3,py:2,fontSize:18,fontWeight:600,borderBottom:1,borderColor:'divider',bgcolor:theme=>alpha(theme.palette.primary.main,0.035)}} id="component-create-title">新建组件</DialogTitle>
  <Tabs value={type} onChange={(_,next)=>changeType(next)} variant="fullWidth" aria-label="新建组件类型" sx={{mx:3,mb:0,flexShrink:0,minHeight:64,borderBottom:1,borderColor:'divider','& .MuiTabs-indicator':{height:3,borderRadius:'3px 3px 0 0'},'& .MuiTab-root':{minWidth:0,minHeight:64,borderRadius:'8px 8px 0 0',gap:1,px:1,whiteSpace:'nowrap',fontWeight:600,textTransform:'none',color:'text.secondary',transition:theme=>theme.transitions.create(['background-color','color']), '&:hover':{bgcolor:theme=>alpha(theme.palette.primary.main,0.04)},'&.Mui-focusVisible':{outline:'2px solid',outlineColor:'primary.main',outlineOffset:-3}},'& .Mui-selected':{bgcolor:theme=>alpha(theme.palette.primary.main,0.08),color:'primary.main'}}}>
   {Object.entries(componentKinds).map(([key,label])=>{const Icon=icons[key as typeof type];return <Tab key={key} value={key} label={label} iconPosition="start" icon={<Icon size={24}/>} id={'create-tab-'+key} aria-controls={'create-panel-'+key}/>;})}
  </Tabs>
  <DialogContent sx={{flex:1,minHeight:0,overflowY:'auto',px:3,py:2,
   '& .MuiTextField-root':{display:'grid',gridTemplateColumns:'112px minmax(0,1fr)',alignItems:'center',gap:2,width:'100%'},
   '& .MuiInputLabel-root':{position:'static',transform:'none',fontSize:13,lineHeight:'20px',color:'text.secondary',whiteSpace:'normal',maxWidth:'none'},
   '& .MuiInputBase-root':{fontSize:13,borderRadius:'8px',minHeight:36,bgcolor:theme=>alpha(theme.palette.primary.main,0.018),transition:theme=>theme.transitions.create(['background-color','box-shadow']), '&:hover':{bgcolor:theme=>alpha(theme.palette.primary.main,0.035)},'&.Mui-focused':{bgcolor:'background.paper'}},
   '& .MuiInputBase-input':{py:'8px'},
   '& .MuiOutlinedInput-notchedOutline legend':{display:'none'},
   '& .MuiOutlinedInput-notchedOutline':{top:0,borderColor:theme=>alpha(theme.palette.text.primary,0.23)},
   '& .MuiInputLabel-root.Mui-focused':{color:'primary.main'},
   '& .MuiInputLabel-root.Mui-error':{color:'error.main'},
   '& .MuiFormControl-root > .MuiFormHelperText-root':{gridColumn:2},
   '& [role=tabpanel]':{display:'grid',gridTemplateColumns:{xs:'1fr',sm:'minmax(0,1fr) minmax(0,1fr)'},columnGap:3,rowGap:1.5},
   '& [role=tabpanel] > *':{margin:'0 !important'},
   '& [data-component-fields]':{display:'contents'},
   '& [data-component-fields] > *':{margin:'0 !important'},
   '& .MuiTypography-root, & [data-wide-field]':{gridColumn:'1 / -1'},
   '& .MuiTypography-root':{color:'primary.main',letterSpacing:0.2},
   '& [data-parameter-pair]':{gridColumn:'1 / -1',gridTemplateColumns:{xs:'1fr',sm:'minmax(0,1fr) minmax(0,1fr)'},columnGap:3,rowGap:1.5},
  }}><Stack role="tabpanel" id={'create-panel-'+type} aria-labelledby={'create-tab-'+type} spacing={1.5} sx={{pt:0}}>
   <Typography sx={{fontSize:12,fontWeight:700,color:'text.secondary',pb:0.5}}>基本信息</Typography>
   <TextField autoFocus label="组件名称" value={entry.name} onChange={e=>setEntry({...entry,name:e.target.value})} error={!!entry.name&&(names.includes(entry.name.trim())||entry.name.trim().length>64)}/>
   <ComponentFields showTypeSelector={false} entry={entry} onChange={setEntry} definition={definition} models={models}/>
  </Stack></DialogContent>
  <DialogActions sx={{px:3,py:1.5,flexShrink:0,borderTop:1,borderColor:'divider',bgcolor:theme=>alpha(theme.palette.primary.main,0.025),'& .MuiButton-root':{borderRadius:'8px',minWidth:80,minHeight:32,px:2,py:0.5,fontSize:13},'& .MuiButton-contained':{boxShadow:'none'}}}><Button onClick={onClose}>取消</Button><Button variant="contained" disabled={!!invalid} onClick={()=>onCreate({...entry,name:entry.name.trim()})}>创建</Button></DialogActions>
 </Dialog>;
}
