import {useId,type ReactNode} from 'react';
import {Box,Stack,Typography} from '@mui/material';
export default function PropertySection({title,children,section}:{title:string;children:ReactNode;section?:string}){
 const id=useId();
 return <Box component="section" data-object-section={section} tabIndex={section?-1:undefined} aria-labelledby={id}
   sx={{'&:focus':{outline:'none'},'&:focus-visible':{outline:'2px solid',outlineColor:'primary.main',outlineOffset:3,borderRadius:'8px'}}}>
  <Typography id={id} component="h3" variant="subtitle2" sx={{fontWeight:600,pb:.75,mb:1.25,borderBottom:1,borderColor:'divider',color:'primary.main'}}>{title}</Typography>
  <Stack spacing={1.25}>{children}</Stack>
 </Box>;
}
