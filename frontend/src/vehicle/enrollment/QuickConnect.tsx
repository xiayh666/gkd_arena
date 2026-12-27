import {useEffect,useState} from 'react';
import {Alert,Button,Checkbox,Divider,FormControlLabel,Stack,TextField,Typography} from '@mui/material';
import {ArrowRight,Globe,Link2,ShieldCheck} from 'lucide-react';
import {useCommand} from '../../ui/useCommand';
import {browserChannel} from '../browserAgent';
import {defaultAgentPort,parseAgentAddress,type AgentAddress,type Nuc} from '../registry';
import {Fingerprint,Help,Note,row} from './AccessParts';
import {OpenFile,ShareAccess,TrustInstructions} from './ConnectPane';
import {joinPrefix,linkLimit} from './invitation';
import {lanIP,type VerifiedAccess} from './profile';
import type {QuickFlow} from './AccessDialog';

export type Prefill=AgentAddress&{access?:Nuc['access'];checked:boolean};
type Props={flow:QuickFlow;apply:(value:Prefill)=>void};

function Continue({flow,address,access,apply}:Props&{address:AgentAddress;access?:VerifiedAccess}){
  const {busy,cancel,submit}=useCommand();
  const [issue,setIssue]=useState('');
  const expired=access&&access.expires<=Date.now();
  function fill(checked:boolean){
    if(access&&access.expires<=Date.now())return setIssue('证书已过期，请联系管理员换证。');
    apply({...address,checked,...(access?{access:{profile:access.profile,expires:access.expires}}:{})});
  }
  useEffect(()=>{
    window.addEventListener('pagehide',cancel);
    return ()=>window.removeEventListener('pagehide',cancel);
  },[cancel]);
  function start(){
    if(busy||flow.busy||expired)return;
    setIssue('');
    void submit(browserChannel(address),{success:()=>fill(true),failure:e=>setIssue(e.message)});
  }
  return <>
    {flow.actions(<>
      {!busy&&<Button size="small" disabled={flow.busy||!!expired} onClick={()=>fill(false)}>仅填入资料</Button>}
      <Button variant="contained" size="small" disabled={flow.busy||!!expired} onClick={busy?cancel:start}
        endIcon={!busy&&<ArrowRight size={16}/>}>
        {busy?'取消检查':issue?'重试连接':'检查并继续'}
      </Button>
    </>)}
    {expired?<Alert severity="error">证书已过期，请联系管理员换证。</Alert>:
      issue&&<Alert severity="warning">{issue} 当前来源为 {window.location.origin}。</Alert>}
  </>;
}

export default function QuickConnect({flow,apply}:Props){
  const [value,setValue]=useState('');
  const [touched,touch]=useState(false);
  const {busy,selection}=flow;
  if(flow.page!=='connect')return null;
  const access=selection?.access;
  const host=lanIP(value);
  const address=parseAgentAddress(access?.profile.host??host??'',defaultAgentPort);
  function input(next:string){
    flow.clear();
    touch(false);
    if(next.includes(joinPrefix)){
      setValue('');
      flow.link(next);
    }else setValue(next);
  }
  function file(next:File){
    setValue('');
    flow.file(next);
  }
  const ready=address&&(!access||selection?.confirmed);
  return <Stack spacing={access?1.5:2.75}>
    {access?<Stack spacing={.75}>
      <Stack {...row}>
        <Typography component="h3" sx={{fontWeight:600,fontSize:14,mr:'auto'}}>核对设备指纹</Typography>
        <Button size="small" disabled={busy} onClick={flow.reset}>换一台设备</Button>
      </Stack>
      <Fingerprint flow={flow}/>
      <FormControlLabel control={<Checkbox size="small" checked={!!selection?.confirmed} disabled={busy} onChange={(_,v)=>flow.confirm(v)}/>}
        label="已与安装终端或管理员核对完整指纹"/>
    </Stack>:<>
      <Stack spacing={1}>
        <TextField label="NUC IP 或接入链接" size="small" autoFocus fullWidth disabled={busy}
          placeholder="192.168.1.20" value={value} onChange={e=>input(e.target.value)} onBlur={()=>touch(true)}
          error={touched&&!!value&&!address} helperText={touched&&value&&!address?'请填写单个内网 IP，或粘贴完整接入链接。':undefined}
          slotProps={{inputLabel:{shrink:true},input:{startAdornment:<Link2 size={19} style={{flexShrink:0,marginRight:8,color:'#756c86'}}/>},
            htmlInput:{maxLength:linkLimit+1,autoComplete:'off',spellCheck:false,autoCapitalize:'none'}}}/>
        <Help>粘贴管理员发来的链接。浏览器已信任证书时，可直接填写局域网 IP。</Help>
      </Stack>
      <Divider sx={{fontSize:12,color:'text.secondary'}}>或</Divider>
      <OpenFile flow={flow} onFile={file}/>
      <Stack spacing={1}>
        <Note icon={ShieldCheck}>只检查加密通道。登录和保存设备都需要你确认。</Note>
        {window.location.protocol==='http:'&&<Note icon={Globe}>本机预览需要 Agent 允许 <code>{window.location.origin}</code> 访问。也可以先填入资料。</Note>}
      </Stack>
    </>}
    {access&&<>
      <Divider/>
      <TrustInstructions flow={flow}/>
      {selection?.confirmed&&<ShareAccess flow={flow}/>}
    </>}
    {ready?<Continue key={access?.fingerprint??address.host}
      flow={flow} apply={apply} address={address} access={access}/>:
      flow.actions(<Button variant="contained" disabled endIcon={<ArrowRight size={16}/>}>检查并继续</Button>)}
  </Stack>;
}
