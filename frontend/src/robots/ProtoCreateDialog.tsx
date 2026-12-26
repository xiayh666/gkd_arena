import {useId,useState} from 'react';
import {Alert,Box,Button,Dialog,DialogActions,DialogContent,DialogTitle,TextField,Typography} from '@mui/material';
import {alpha} from '@mui/material/styles';
import type {RobotVariant,RobotVariantSpec} from '../api';

export default function ProtoCreateDialog({variants,busy,blocked,onClose,onCreate}:{
 variants:RobotVariant[];busy:boolean;blocked:boolean;onClose:()=>void;onCreate:(spec:RobotVariantSpec)=>Promise<void>;
}){
 const titleId=useId(),nameId=useId(),sourceFieldId=useId();
 const [name,setName]=useState(''),[sourceId,setSourceId]=useState('default'),[error,setError]=useState('');
 const source=variants.find(variant=>variant.id===sourceId);
 const trimmed=name.trim(),tooLong=[...trimmed].length>64;
 const invalid=!trimmed||tooLong||!source||blocked||busy;
 return <Dialog open onClose={()=>{if(!busy)onClose();}} aria-labelledby={titleId} fullWidth maxWidth={false} slotProps={{paper:{sx:{width:520,height:352,maxWidth:'calc(100vw - 32px)',maxHeight:'calc(100dvh - 32px)',m:2,borderRadius:'12px',bgcolor:'background.paper',backgroundImage:'none',boxShadow:'0 16px 48px rgba(29,27,32,.18), 0 3px 10px rgba(29,27,32,.10)'}}}}>
  <Box component="form" aria-busy={busy} onSubmit={async event=>{
   event.preventDefault();if(invalid||!source)return;
   setError('');
   try{await onCreate({...source.spec,name:trimmed});onClose();}
   catch(e){setError('创建 PROTO 失败：'+String(e));}
  }} sx={{display:'flex',flexDirection:'column',flex:1,minHeight:0}}>
   <DialogTitle id={titleId} sx={{px:3,py:2,fontSize:18,fontWeight:600,flexShrink:0,borderBottom:1,borderColor:'divider',bgcolor:theme=>alpha(theme.palette.primary.main,0.035)}}>新建 PROTO</DialogTitle>
   <DialogContent sx={{flex:1,minHeight:0,overflowY:'auto',px:3,py:2,display:'grid',alignContent:'start',gap:1.5,
    '& .MuiTextField-root':{display:'grid',gridTemplateColumns:'104px minmax(0,1fr)',alignItems:'center',columnGap:2},
    '& .MuiInputLabel-root':{position:'static',transform:'none',fontSize:13,color:'text.secondary',maxWidth:'none'},
    '& .MuiInputLabel-root.Mui-focused':{color:'primary.main'},'& .MuiInputLabel-root.Mui-error':{color:'error.main'},
    '& .MuiInputBase-root':{fontSize:13,minHeight:36,borderRadius:'8px',bgcolor:theme=>alpha(theme.palette.primary.main,0.018),'&:hover':{bgcolor:theme=>alpha(theme.palette.primary.main,0.035)},'&.Mui-focused':{bgcolor:'background.paper'}},
    '& .MuiInputBase-input':{py:'8px'},'& .MuiOutlinedInput-notchedOutline':{top:0,borderColor:theme=>alpha(theme.palette.text.primary,0.23)},
    '& .MuiOutlinedInput-notchedOutline legend':{display:'none'},'& .MuiFormHelperText-root':{gridColumn:2,mx:0},
   }}>
    <Typography sx={{fontSize:12,fontWeight:700,color:'primary.main'}}>基本信息</Typography>
    <TextField id={nameId} autoFocus required fullWidth label="PROTO 名称" value={name} disabled={busy} error={tooLong} helperText={tooLong?'名称不能超过 64 个字符':undefined} onChange={event=>setName(event.target.value)}/>
    <TextField id={sourceFieldId} select fullWidth label="来源配置" value={sourceId} disabled={busy} slotProps={{select:{native:true},inputLabel:{shrink:true}}} onChange={event=>setSourceId(event.target.value)} helperText="新 PROTO 继承来源的模型和组件配置，不会修改原配置。">
     {variants.map(variant=><option key={variant.id} value={variant.id}>{variant.id==='default'?'基础配置':variant.spec.name}</option>)}
    </TextField>
    {error&&<Alert severity="error">{error}</Alert>}
   </DialogContent>
   <DialogActions sx={{px:3,py:1.5,flexShrink:0,borderTop:1,borderColor:'divider',bgcolor:theme=>alpha(theme.palette.primary.main,0.025),'& .MuiButton-root':{borderRadius:'8px',minWidth:80,minHeight:32,px:2,py:0.5,fontSize:13},'& .MuiButton-contained':{boxShadow:'none'}}}>
    <Button type="button" disabled={busy} onClick={onClose}>取消</Button>
    <Button type="submit" variant="contained" disabled={invalid}>{busy?'正在创建…':'创建'}</Button>
   </DialogActions>
  </Box>
 </Dialog>;
}
