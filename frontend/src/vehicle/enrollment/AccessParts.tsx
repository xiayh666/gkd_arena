import type {ReactNode} from 'react';
import {Box,Button,IconButton,Stack,Tooltip,Typography} from '@mui/material';
import {alpha} from '@mui/material/styles';
import {Copy,Download,Info,type LucideIcon} from 'lucide-react';
import type {Enrollment} from './useEnrollment';

export const row={direction:'row' as const,sx:{alignItems:'center',gap:1,flexWrap:'wrap'}};
export const pair={display:'grid',gridTemplateColumns:{xs:'minmax(0,1fr)',sm:'repeat(2,minmax(0,1fr))'},gap:{xs:1.25,sm:2},alignItems:'start'};

export function Section({title,icon:Icon,children}:{title:string;icon:LucideIcon;children:ReactNode}){
  return <Stack spacing={1.25}>
    <Stack direction="row" sx={{gap:1,alignItems:'center','& svg':{color:'primary.main'}}}>
      <Icon size={17}/><Typography component="h3" sx={{fontSize:14,fontWeight:600}}>{title}</Typography>
    </Stack>
    {children}
  </Stack>;
}

export function Help({children}:{children:ReactNode}){
  return <Typography variant="body2" sx={{fontSize:13,lineHeight:1.65,color:'text.secondary'}}>{children}</Typography>;
}

export function Note({children,icon:Icon=Info,tone='neutral'}:{
  children:ReactNode;icon?:LucideIcon;tone?:'neutral'|'warning'|'success';
}){
  const tint=tone==='warning'?'#924800':tone==='success'?'success.dark':'text.secondary';
  return <Box sx={{display:'flex',alignItems:'flex-start',gap:1,color:tint,fontSize:13,lineHeight:'21px',
    '& > svg':{mt:'2px',flexShrink:0}}}><Icon size={16}/><Box sx={{minWidth:0}}>{children}</Box></Box>;
}

export function CopyLine({value,name,flow,grouped=false}:{value:string;name:string;flow:Enrollment;grouped?:boolean}){
  return <Box sx={{display:'flex',alignItems:'center',gap:1,py:1,pl:1.75,pr:1,borderRadius:'8px',
    bgcolor:t=>alpha(t.palette.primary.main,.06)}}>
    <Box component="code" sx={{fontSize:13,flex:1,minWidth:0,overflowWrap:'anywhere',userSelect:'all',lineHeight:1.65,
      ...(grouped?{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,24ch),max-content))',columnGap:2}:null)}}>
      {grouped?value.match(/.{1,24}/g)?.map((part,i)=>
        <Box key={i} component="span" sx={{display:'inline-block',maxWidth:'100%'}}>{part.replace(/:$/,'')}</Box>):value}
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
  const remaining=access.expires-Date.now();
  const ending=remaining<=30*86_400_000;
  return <Stack spacing={.5}>
    <Stack {...row}>
      <Typography variant="body2" sx={{fontWeight:600,fontVariantNumeric:'tabular-nums',mr:'auto',overflowWrap:'anywhere'}}>
        {access.profile.host.includes(':')?'['+access.profile.host+']':access.profile.host}:{access.profile.port}
      </Typography>
      <Typography variant="caption" sx={{color:remaining<=0?'error.main':ending?'#924800':'text.secondary'}}>
        {remaining<=0?'证书已过期 · ':ending?'请尽快换证 · ':''}{new Date(access.expires).toLocaleDateString('zh-CN')} 到期
      </Typography>
    </Stack>
    <Typography variant="caption" sx={{color:'text.secondary'}}>根证书 SHA-256</Typography>
    <CopyLine name="根证书指纹" flow={flow} value={access.fingerprint} grouped/>
  </Stack>;
}
