import {useEffect,useState} from 'react';
import {Button,Stack,Typography} from '@mui/material';
import {Cable} from 'lucide-react';
import {useCommand} from '../ui/useCommand';
import {browserChannel} from './browserAgent';
import {channelFailure} from './agentChannel';
import {agentEndpoint,type AgentAddress} from './registry';

export default function ChannelCheck({address,disabled,checked}:{address:AgentAddress;disabled?:boolean;checked?:boolean}){
  const endpoint=agentEndpoint(address);
  return <Check key={endpoint} endpoint={endpoint} address={address} disabled={disabled} checked={checked}/>;
}

function Check({endpoint,address,disabled,checked}:{endpoint:string;address:AgentAddress;disabled?:boolean;checked?:boolean}){
  const {busy,submit,cancel}=useCommand();
  const [result,setResult]=useState<{error?:string}|undefined>(checked?{}:undefined);
  useEffect(()=>{
    window.addEventListener('pagehide',cancel);
    return ()=>window.removeEventListener('pagehide',cancel);
  },[cancel]);
  const check=()=>{
    setResult(undefined);
    void submit(browserChannel(address),{
      success:()=>setResult({}),
      failure:reason=>setResult({error:reason.message}),
    });
  };
  return <Stack spacing={.5}>
    <Stack direction="row" sx={{alignItems:'center',gap:1,flexWrap:'wrap'}}>
      <Typography component="code" variant="body2" sx={{flex:'1 1 180px',fontSize:13,overflowWrap:'anywhere',userSelect:'all'}}>
        {endpoint}
      </Typography>
      <Button size="small" variant="outlined" type="button" startIcon={<Cable size={16}/>}
        onClick={busy?cancel:check} disabled={disabled}>{busy?'取消检查':'检查连接'}</Button>
    </Stack>
    <Typography role="status" variant="caption" sx={{color:result?.error?'error.main':result?'success.main':'text.secondary'}}>
      {busy?'正在检查 WSS 通道…':result?.error??(result?'WSS 通道可达，未尝试 SSH 登录。':'仅检查加密通道，不发送 SSH 账号或密码。')}
      {result?.error===channelFailure&&<> 当前网页来源为 <code>{window.location.origin}</code>。</>}
    </Typography>
  </Stack>;
}
