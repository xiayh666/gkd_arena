import {DialogActions,DialogTitle,IconButton,Stack,Typography} from '@mui/material';
import {alpha} from '@mui/material/styles';
import {X,type LucideIcon} from 'lucide-react';
import {type ReactNode} from 'react';

export const mono='ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", "Noto Sans Mono CJK SC", monospace';
export const inset={xs:2,sm:3.5};
export const windowPaper={
  m:{xs:1,sm:3},maxWidth:{xs:'calc(100vw - 16px)',sm:'calc(100vw - 48px)'},
  maxHeight:{xs:'calc(100dvh - 16px)',sm:'calc(100dvh - 48px)'},
  borderRadius:'12px',overflow:'hidden',bgcolor:'background.paper',backgroundImage:'none',
  boxShadow:'0 16px 48px #1d1b202e, 0 3px 10px #1d1b201a',
  '& .MuiButton-root':{borderRadius:'8px',fontSize:13,boxShadow:'none',px:1.5,minHeight:34},
  '& .MuiButton-text':{px:1},
  '& .MuiButton-startIcon':{mr:.75},
  '& .MuiInputBase-root':{minHeight:39,fontSize:14,bgcolor:'#fff',borderRadius:'8px'},
  '& .MuiOutlinedInput-notchedOutline':{top:0,borderColor:'#cbc5d4'},
  '& .MuiOutlinedInput-notchedOutline legend':{display:'none'},
  '& .MuiInputLabel-root':{position:'static',transform:'none',maxWidth:'100%',whiteSpace:'normal',
    mb:.75,fontSize:13,lineHeight:'20px',color:'text.primary',fontWeight:500,pointerEvents:'auto'},
  '& .MuiInputLabel-root.Mui-error':{color:'error.main'},
  '& .MuiFormHelperText-root':{mx:0},
  '& .MuiTextField-root':{minWidth:0},
  '& .MuiAlert-root':{borderRadius:'8px',py:.25,fontSize:13,overflowWrap:'anywhere'},
  '& .MuiFormControlLabel-root':{mx:0,alignItems:'flex-start',minWidth:0},
  '& .MuiFormControlLabel-label':{fontSize:13,py:.5,lineHeight:'20px'},
  '& .MuiCheckbox-root':{p:.5,ml:-.5,mr:.5},
  '& code':{fontFamily:mono,overflowWrap:'anywhere'},
  '& .MuiButtonBase-root.Mui-focusVisible':{outline:'2px solid',outlineColor:'primary.main',outlineOffset:-3},
  '& .MuiButton-contained.Mui-focusVisible':{outlineColor:'primary.contrastText'},
};

export function WindowHeading({id,icon:Icon,children,onClose,disabled=false,action}:{
  id?:string;icon:LucideIcon;children:ReactNode;onClose:()=>void;disabled?:boolean;action?:ReactNode;
}){
  return <Stack direction="row" sx={{gap:{xs:.5,sm:1.25},alignItems:'center',pl:inset,pr:{xs:1,sm:2},py:{xs:1.25,sm:1.75},flexShrink:0}}>
    <DialogTitle id={id} sx={{p:0,mr:'auto',display:'flex',alignItems:'center',gap:1.25,fontSize:18,
      lineHeight:1.3,fontWeight:600,'& > svg':{color:'primary.main',flexShrink:0}}}>
      <Icon size={21}/>{children}
    </DialogTitle>
    {action}
    <IconButton disabled={disabled} aria-label="关闭" onClick={onClose}><X size={19}/></IconButton>
  </Stack>;
}

export function WindowFooter({notice,children}:{notice?:string;children?:ReactNode}){
  return <DialogActions disableSpacing sx={{px:inset,py:{xs:1.25,sm:1.75},flexWrap:'wrap',gap:1,minHeight:{xs:56,sm:64},
    bgcolor:t=>alpha(t.palette.primary.main,.023),'&& .MuiButton-root':{px:{xs:1.25,sm:2},minHeight:36}}}>
    <Typography role="status" variant="caption"
      sx={{display:notice?'block':'none',color:'text.secondary',flex:'1 1 126px',mr:'auto',overflowWrap:'anywhere',lineHeight:1.5}}>{notice}</Typography>
    {children}
  </DialogActions>;
}
