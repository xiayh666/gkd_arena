import {useId, useState, type ReactNode} from 'react';
import {Box, ButtonBase, Stack} from '@mui/material';
import {ChevronRight, type LucideIcon} from 'lucide-react';

export default function InspectorGroup({title,icon:Icon,section,children}:{
  title:string; icon:LucideIcon; section?:string; children:ReactNode;
}) {
  const [open,setOpen]=useState(true);
  const id=useId();
  return <Box component="section" aria-label={title} data-object-section={section} tabIndex={-1}
    onFocus={e=>{if(e.target===e.currentTarget)setOpen(true);}} sx={{borderBottom:1,borderColor:'divider',containerType:'inline-size',
      '--inspector-label':'80px','@container (max-width: 280px)':{'--inspector-label':'68px'}}}>
    <Box component="h3" sx={{m:0}}>
      <ButtonBase aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}
        sx={{width:'100%',px:1.25,py:1,gap:1,justifyContent:'flex-start',fontSize:13,fontWeight:600,
          bgcolor:'action.hover','&.Mui-focusVisible':{outline:'2px solid',outlineColor:'primary.main',outlineOffset:-2}}}>
        <ChevronRight size={14} style={{transform:open?'rotate(90deg)':undefined}}/>
        <Icon size={16} strokeWidth={1.7}/>{title}
      </ButtonBase>
    </Box>
    <div id={id} hidden={!open}><Stack spacing={1} sx={{px:1.5,py:1.25}}>{children}</Stack></div>
  </Box>;
}
