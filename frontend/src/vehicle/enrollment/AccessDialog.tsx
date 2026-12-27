import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Alert,Box,Button,Dialog,DialogActions,DialogContent,DialogTitle,LinearProgress,Tab,Tabs,Typography} from '@mui/material';
import {alpha} from '@mui/material/styles';
import {FileKey2,Laptop,Network,PackagePlus} from 'lucide-react';
import type {Application} from '../../core/application';
import {ClientPane,SignPane} from './AdminPanes';
import {ConnectPane,type ConnectionOptions} from './ConnectPane';
import type {VerifiedAccess} from './profile';
import {useEnrollment,type Enrollment,type Page} from './useEnrollment';

const pages=[
  {value:'connect',label:'接入电脑',Icon:Laptop},
  {value:'sign',label:'签发证书',Icon:FileKey2},
  {value:'clients',label:'访问权限',Icon:Network},
] as const;
const quickPages=[
  {value:'connect',label:'接入已有设备',Icon:Laptop},
  {value:'setup',label:'自动安装',Icon:PackagePlus},
] as const;

export type QuickFlow=Enrollment&{actions:(buttons:ReactNode)=>ReactNode};

type Props=ConnectionOptions & {
  app:Application<never>;
  host?:string;
  user?:string;
  renew?:boolean;
  installer?:ReactNode;
  onApply?:(access:VerifiedAccess)=>void;
  quick?:{
    initial:'connect'|'setup';
    invitation?:string;
    connect:(flow:QuickFlow)=>ReactNode;
    setup:(flow:QuickFlow)=>ReactNode;
  };
  onClose:()=>void;
};

export default function AccessDialog({app,host='',user='',renew=false,saved,installer,check,quick,onApply,onClose}:Props){
  const flow=useEnrollment(app,quick?.initial);
  const tabs=quick?quickPages:pages;
  const invitation=quick?.invitation;
  useEffect(()=>{if(invitation)flow.link(invitation);},[invitation]);
  const {page,busy,selection,error,notice}=flow;
  const [footer,setFooter]=useState<HTMLDivElement|null>(null);
  const quickFlow:QuickFlow={...flow,actions:buttons=><>{footer&&createPortal(buttons,footer)}</>};
  const content=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{if(content.current)content.current.scrollTop=0;},[page,selection?.access]);
  const close=()=>{flow.clear();onClose();};
  return <Dialog open onClose={close} maxWidth={false} aria-labelledby="nuc-access-title"
    slotProps={{paper:{sx:{
      width:712,height:648,m:{xs:1,sm:3},maxWidth:{xs:'calc(100vw - 16px)',sm:'calc(100vw - 48px)'},
      maxHeight:{xs:'calc(100dvh - 16px)',sm:'calc(100dvh - 48px)'},borderRadius:'12px',overflow:'hidden',
      bgcolor:'background.paper',backgroundImage:'none',boxShadow:'0 16px 48px #1d1b202e, 0 3px 10px #1d1b201a',
      '& .MuiButton-root,& .MuiOutlinedInput-root':{borderRadius:'8px'},
      '& .MuiButton-root':{fontSize:13,boxShadow:'none',px:1.5,minHeight:32},
      '& .MuiInputBase-root':{fontSize:14},
    }}}}>
    <DialogTitle id="nuc-access-title" sx={{px:{xs:2,sm:3},py:1.75,fontSize:18,fontWeight:600}}>{quick?'快速接入 NUC':'NUC 局域网接入'}</DialogTitle>
    <Tabs value={page} variant="fullWidth" aria-label="局域网接入方式" onChange={(_,next:Page)=>flow.go(next)}
      sx={{mx:{xs:1,sm:3},minHeight:50,flexShrink:0,'& .MuiTabs-indicator':{height:3,borderRadius:'3px 3px 0 0'},
        '& .MuiTab-root':{minWidth:0,minHeight:50,borderRadius:'8px 8px 0 0',gap:.75,px:.5,fontSize:{xs:13,sm:14},fontWeight:600,
          '&:hover':{bgcolor:t=>alpha(t.palette.primary.main,.04)},'&.Mui-selected':{bgcolor:t=>alpha(t.palette.primary.main,.08)},
          '&.Mui-focusVisible':{outline:'2px solid',outlineColor:'primary.main',outlineOffset:-3},
          '& svg':{display:{xs:'none',sm:'block'}}}}}>
      {tabs.map(({value,label,Icon})=><Tab key={value} {...{value,label}} icon={<Icon size={18}/>} iconPosition="start"
        id={'access-tab-'+value} aria-controls={'access-panel-'+value}/>)}
    </Tabs>
    {busy&&<LinearProgress aria-label="正在处理证书" sx={{minHeight:2,height:2}}/>}
    <DialogContent dividers ref={content} sx={{flex:1,minHeight:0,px:{xs:2,sm:3},py:2,overflowWrap:'anywhere'}}>
      {tabs.map(({value})=><Box key={value} role="tabpanel" hidden={page!==value} id={'access-panel-'+value} aria-labelledby={'access-tab-'+value}>
        {quick?(page===value&&(value==='setup'?quick.setup(quickFlow):quick.connect(quickFlow))):
          value==='sign'?((page==='sign'||selection?.source==='issued')&&<SignPane flow={flow} host={host} user={user} installer={installer} renew={renew}/>):
          page!==value?null:value==='connect'?<ConnectPane flow={flow} saved={saved} check={check}/>:<ClientPane flow={flow}/>}
      </Box>)}
    </DialogContent>
    {error&&<Alert severity="error" onClose={flow.clear} sx={{borderRadius:0,overflowWrap:'anywhere'}}>{error}</Alert>}
    <DialogActions disableSpacing sx={{px:{xs:1,sm:3},py:1.4,flexWrap:'wrap',gap:.5,
      '&& .MuiButton-root':{px:{xs:1,sm:1.5},minWidth:{xs:44,sm:64}}}}>
      <Typography role="status" variant="caption" color="text.secondary"
        sx={{flex:notice?'1 1 104px':'1 1 0',mr:'auto',overflowWrap:'anywhere'}}>{notice}</Typography>
      <Button onClick={close}>关闭</Button>
      {quick&&<div ref={setFooter} style={{display:'contents'}}/>}
      {page==='connect'&&onApply&&<Button variant="contained" disabled={busy||!selection?.confirmed}
        onClick={()=>{if(selection?.confirmed)onApply(selection.access);}}>填入设备</Button>}
      {page==='sign'&&selection?.source==='issued'&&<Button variant="contained" disabled={busy}
        onClick={()=>flow.go('connect')}>接入这台电脑</Button>}
    </DialogActions>
  </Dialog>;
}
