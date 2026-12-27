import type {ReactNode} from 'react';
import {Box,Button,IconButton,Stack,Tooltip,Typography} from '@mui/material';
import {alpha} from '@mui/material/styles';
import {Copy,Download,type LucideIcon} from 'lucide-react';
import type {Enrollment} from './useEnrollment';

export const row={direction:'row' as const,sx:{alignItems:'center',gap:1,flexWrap:'wrap'}};
export const pair={display:'grid',gridTemplateColumns:{xs:'minmax(0,1fr)',sm:'repeat(2,minmax(0,1fr))'},gap:1.5};

export function Section({title,icon:Icon,children}:{title:string;icon:LucideIcon;children:ReactNode}){
  return <Stack spacing={1}>
    <Stack direction="row" sx={{gap:1,alignItems:'center',color:'primary.main'}}>
      <Icon size={17}/><Typography component="h3" variant="subtitle2" sx={{fontWeight:650}}>{title}</Typography>
    </Stack>
    {children}
  </Stack>;
}

export function Help({children}:{children:ReactNode}){
  return <Typography variant="body2" color="text.secondary" sx={{fontSize:13,lineHeight:1.7}}>{children}</Typography>;
}

export function CopyLine({value,name,flow,grouped=false}:{value:string;name:string;flow:Enrollment;grouped?:boolean}){
  return <Box sx={{display:'flex',alignItems:'center',gap:1,py:.8,px:1.25,borderRadius:'8px',
    bgcolor:t=>alpha(t.palette.primary.main,.055)}}>
    <Box component="code" sx={{fontSize:12.5,flex:1,minWidth:0,overflowWrap:'anywhere',userSelect:'all',lineHeight:1.65,
      ...(grouped?{display:'grid',gridTemplateColumns:{xs:'1fr',sm:'repeat(2,max-content)'},columnGap:1}:null)}}>
      {grouped?value.match(/.{1,24}/g)?.map((part,i)=>
        <Box key={i} component="span" sx={{display:'inline-block',maxWidth:'100%',mr:.6}}>{part}</Box>):value}
    </Box>
    <Tooltip title={'复制'+name}><span>
      <IconButton size="small" disabled={flow.busy} aria-label={'复制'+name} onClick={()=>flow.copy(value,name)}><Copy size={16}/></IconButton>
    </span></Tooltip>
  </Box>;
}

export function Tool({flow,installer}:{flow:Enrollment;installer?:ReactNode}){
  return <Stack spacing={1}>
    <Stack {...row}>
      <Button variant="outlined" size="small" startIcon={<Download size={15}/>} disabled={flow.busy} onClick={flow.tool}>下载车端工具</Button>
      {installer}
    </Stack>
    {flow.hash&&<>
      <Help>在 NUC 上用 <code>sha256sum arena-lan.py</code> 核对文件后再执行。</Help>
      <CopyLine name="工具摘要" value={flow.hash} flow={flow}/>
    </>}
  </Stack>;
}

export function Fingerprint({flow}:{flow:Enrollment}){
  const access=flow.selection!.access;
  const ending=access.expires-Date.now()<=30*86_400_000;
  return <Stack spacing={.5}>
    <Stack {...row}>
      <Typography variant="body2" sx={{fontWeight:600,mr:'auto',overflowWrap:'anywhere'}}>
        {access.profile.host.includes(':')?'['+access.profile.host+']':access.profile.host}:{access.profile.port}
      </Typography>
      <Typography variant="caption" color={ending?'warning.main':'text.secondary'}>
        {ending?'请尽快换证 · ':''}{new Date(access.expires).toLocaleDateString('zh-CN')} 到期
      </Typography>
    </Stack>
    <Typography variant="caption" color="text.secondary">根证书 SHA-256</Typography>
    <CopyLine name="根证书指纹" flow={flow} value={access.fingerprint} grouped/>
  </Stack>;
}
