import {useEffect,useState} from 'react';
import {Alert,Box,Button,Checkbox,Divider,FormControlLabel,Stack,TextField,Typography} from '@mui/material';
import {ArrowRight,Cable,FileUp,Link2,ShieldCheck} from 'lucide-react';
import {useCommand} from '../../ui/useCommand';
import {browserChannel} from '../browserAgent';
import {defaultAgentPort,parseAgentAddress,type AgentAddress,type Nuc} from '../registry';
import {Fingerprint,Help,row,Section} from './AccessParts';
import {OpenFile,TrustInstructions} from './ConnectPane';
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
  const {busy,selection}=flow;
  const access=selection?.access;
  const host=lanIP(value);
  const address=parseAgentAddress(access?.profile.host??host??'',defaultAgentPort);
  function input(next:string){
    flow.clear();
    if(next.includes(joinPrefix)){
      setValue('');
      flow.link(next);
    }else setValue(next);
  }
  function file(next:File){
    setValue('');
    flow.file(next);
  }
  return <Stack spacing={1.75}>
    {access?<Section icon={ShieldCheck} title="确认设备">
      <Fingerprint flow={flow}/>
      <Stack {...row}>
        <FormControlLabel sx={{m:0,mr:'auto','& .MuiCheckbox-root':{p:.5,ml:-.5,mr:.4}}}
          control={<Checkbox size="small" checked={!!selection?.confirmed} disabled={busy} onChange={(_,v)=>flow.confirm(v)}/>}
          label={<Typography variant="body2" sx={{fontSize:13}}>已与安装终端或管理员核对完整指纹</Typography>}/>
        <Button size="small" disabled={busy} onClick={flow.reset}>换一台设备</Button>
      </Stack>
    </Section>:<Section icon={Link2} title="已安装 Arena Agent">
      <Help>粘贴管理员发来的接入链接。已信任证书时，直接填局域网 IP 即可。</Help>
      <TextField label="NUC IP 或接入链接" size="small" autoFocus fullWidth disabled={busy}
        placeholder="192.168.1.20" value={value} onChange={e=>input(e.target.value)}
        error={!!value&&!address} helperText={value&&!address?'请填写单个内网 IP，或粘贴完整接入链接。':undefined}
        slotProps={{htmlInput:{maxLength:linkLimit+1,autoComplete:'off',spellCheck:false,autoCapitalize:'none'}}}/>
    </Section>}
    {access?<TrustInstructions flow={flow}/>:<Box sx={{border:'1px dashed',borderColor:'divider',borderRadius:'10px',py:2.5,px:1.5}}
      onDragOver={e=>e.preventDefault()} onDrop={e=>{
        e.preventDefault();
        if(!busy&&e.dataTransfer.files.length===1)file(e.dataTransfer.files[0]);
      }}>
      <Stack sx={{alignItems:'center',gap:1,color:'text.secondary'}}>
        <FileUp size={24}/>
        <Typography variant="body2">拖入 .arena-nuc.json，或从电脑选择</Typography>
        <OpenFile flow={flow} onFile={file}/>
      </Stack>
    </Box>}
    <Divider/>
    <Section icon={Cable} title="连接检查">
      <Help>只检查加密通道，成功后自动填入设备资料。登录和保存需要你确认。</Help>
      {window.location.protocol==='http:'&&<Help>本机预览需要 Agent 已允许 {window.location.origin}。只授权正式站的设备可以先填入资料。</Help>}
      {address&&(!access||selection?.confirmed)&&<Continue key={access?.fingerprint??address.host}
        flow={flow} apply={apply} address={address} access={access}/>}
    </Section>
    {selection?.confirmed&&<Stack {...row}>
      <Button size="small" startIcon={<Link2 size={16}/>} disabled={busy} onClick={flow.share}>复制接入链接</Button>
      <Button size="small" disabled={busy} onClick={()=>flow.download('profile')}>导出接入文件</Button>
    </Stack>}
  </Stack>;
}
