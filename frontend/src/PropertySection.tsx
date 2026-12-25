import {useId,type ReactNode} from 'react';
import {Box,Stack,Typography} from '@mui/material';
export default function PropertySection({title,children}:{title:string;children:ReactNode}){
 const id=useId();
 return <Box component="section" aria-labelledby={id}>
  <Typography id={id} component="h3" variant="subtitle2" sx={{fontWeight:600,pb:.75,mb:1.25,borderBottom:1,borderColor:'divider',color:'primary.main'}}>{title}</Typography>
  <Stack spacing={1.25}>{children}</Stack>
 </Box>;
}
