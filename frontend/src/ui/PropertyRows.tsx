import type {ReactNode} from 'react';
import {Box,Typography} from '@mui/material';
// Inspector rows follow the robot property's aligned label/value grid.
export function PropertyRows({children}:{children:ReactNode}){
 return <Box sx={{display:'grid',gridTemplateColumns:'var(--inspector-label, 112px) minmax(0,1fr)',columnGap:1.5,rowGap:1.25,alignItems:'start','@container (max-width: 280px)':{gridTemplateColumns:'var(--inspector-label, 88px) minmax(0,1fr)'},'& .MuiTextField-root':{minWidth:0,width:'100%'},'& .MuiInputBase-root':{fontSize:13,background:'transparent'},'& .MuiInputBase-input':{py:.5},'& .MuiInput-root:before':{borderBottomColor:'transparent'},'& .MuiInput-root:hover:not(.Mui-disabled):before':{borderBottomColor:'divider'},'& input[type=number]':{MozAppearance:'textfield'},'& input::-webkit-inner-spin-button':{WebkitAppearance:'none'}}}>{children}</Box>;
}
export function PropertyRow({label,children}:{label:string;children:ReactNode}){
 return <Box sx={{display:'contents'}}><Typography component="div" variant="body2" color="text.secondary" sx={{fontSize:13,py:.5,lineHeight:1.6}}>{label}</Typography><Box sx={{minWidth:0}}>{children}</Box></Box>;
}
