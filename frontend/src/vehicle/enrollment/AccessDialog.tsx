import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Alert,Box,Button,Dialog,DialogContent,LinearProgress,Tab,Tabs} from '@mui/material';
import {alpha} from '@mui/material/styles';
import {Cable,FileKey2,Laptop,Network,PackagePlus,ShieldCheck} from 'lucide-react';
import type {Application} from '../../core/application';
import {inset,WindowFooter,WindowHeading,windowPaper} from './Window';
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
    slotProps={{paper:{sx:{...windowPaper,width:696,height:{xs:708,sm:quick?586:644}}}}}>
    <WindowHeading icon={quick?Cable:ShieldCheck} id="nuc-access-title" onClose={close}>
      {quick?'快速接入 NUC':'NUC 局域网接入'}
    </WindowHeading>
    <Tabs value={page} variant="fullWidth" aria-label="局域网接入方式" onChange={(_,next:Page)=>flow.go(next)}
      sx={{mx:{xs:1,sm:3.5},minHeight:48,flexShrink:0,'& .MuiTabs-indicator':{height:3,borderRadius:'3px 3px 0 0'},
        '& .MuiTab-root':{minWidth:0,minHeight:48,borderRadius:'8px 8px 0 0',px:.5,fontSize:{xs:13,sm:14},fontWeight:600,
          '&:hover':{bgcolor:t=>alpha(t.palette.primary.main,.04)},'&.Mui-selected':{bgcolor:t=>alpha(t.palette.primary.main,.075)},
          '& svg':{display:{xs:quick?'block':'none',sm:'block'}}}}}>
      {tabs.map(({value,label,Icon})=><Tab key={value} {...{value,label}} icon={<Icon size={18}/>} iconPosition="start"
        id={'access-tab-'+value} aria-controls={'access-panel-'+value}/>)}
    </Tabs>
    <Box sx={{position:'relative'}}>{busy&&<LinearProgress aria-label="正在处理证书" sx={{position:'absolute',left:0,right:0,height:2}}/>}</Box>
    <DialogContent dividers ref={content} sx={{minHeight:0,flex:1,px:inset,py:{xs:1.75,sm:2.5},overflowWrap:'anywhere',overscrollBehavior:'contain'}}>
      {tabs.map(({value})=><Box key={value} role="tabpanel" hidden={page!==value} id={'access-panel-'+value} aria-labelledby={'access-tab-'+value}>
        {quick?(value==='setup'?<Box key={selection?.confirmed?selection.access.fingerprint:'draft'}>{quick.setup(quickFlow)}</Box>:quick.connect(quickFlow)):
          value==='sign'?((page==='sign'||selection?.source==='issued')&&<SignPane flow={quickFlow} host={host} user={user} installer={installer} renew={renew}/>):
          page!==value?null:value==='connect'?<ConnectPane flow={flow} saved={saved} check={check}/>:<ClientPane flow={flow}/>}
      </Box>)}
    </DialogContent>
    {error&&<Alert severity="error" onClose={flow.clear} sx={{mx:inset,my:1,maxHeight:'20dvh',overflowY:'auto'}}>{error}</Alert>}
    <WindowFooter notice={notice}>
      <div ref={setFooter} style={{display:'contents'}}/>
      {page==='connect'&&onApply&&<Button variant="contained" disabled={busy||!selection?.confirmed}
        onClick={()=>{if(selection?.confirmed)onApply(selection.access);}}>填入设备</Button>}
      {page==='sign'&&selection?.source==='issued'&&<Button variant="contained" disabled={busy}
        onClick={()=>flow.go('connect')}>接入这台电脑</Button>}
      {!quick&&(page==='clients'||(page==='connect'&&!onApply))&&<Button onClick={close}>完成</Button>}
    </WindowFooter>
  </Dialog>;
}
