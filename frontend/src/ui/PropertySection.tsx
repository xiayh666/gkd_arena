import {useId,type ReactNode} from 'react';
import {Box,Stack,Typography} from '@mui/material';
export default function PropertySection({title,children,section,icon,action}:{
 title:string;children:ReactNode;section?:string;icon?:ReactNode;action?:ReactNode;
}){
 const id=useId();
 return <Box component="section" data-object-section={section} tabIndex={section?-1:undefined} aria-labelledby={id}
   sx={{'&:focus':{outline:'none'},'&:focus-visible':{outline:'2px solid',outlineColor:'primary.main',outlineOffset:3,borderRadius:'8px'}}}>
  <Box sx={{display:'flex',alignItems:'center',gap:.5,flexWrap:'wrap',pb:action ? .5 : .75,
     mb:1.25,borderBottom:1,borderColor:'divider'}}>
    <Typography id={id} component="h3" variant="subtitle2" sx={{display:'flex',alignItems:'center',gap:1,
      mr:'auto',fontWeight:600,color:icon?'text.primary':'primary.main','& svg':{color:'primary.main'}}}>{icon}{title}</Typography>
    {action}
  </Box>
  <Stack spacing={1.25}>{children}</Stack>
 </Box>;
}
