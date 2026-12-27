import {useEffect,useState,type ReactNode} from 'react';
import {Button,Stack,Typography} from '@mui/material';
import {Cable,CheckCircle2} from 'lucide-react';
import {useCommand} from '../ui/useCommand';
import {mono} from './enrollment/Window';
import {browserChannel} from './browserAgent';
import {channelFailure} from './agentChannel';
import {agentEndpoint,type AgentAddress} from './registry';

type Props={address:AgentAddress;disabled?:boolean;checked?:boolean;
  children?:(action:ReactNode,status:ReactNode)=>ReactNode;
};

export default function ChannelCheck({address,...options}:Props){
  const endpoint=agentEndpoint(address);
  return <Check key={endpoint} endpoint={endpoint} address={address} {...options}/>;
}

function Check({endpoint,address,disabled,checked,children}:Props&{endpoint:string}){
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
  const action=<Button size="small" type="button" startIcon={children?undefined:result&&!result.error?<CheckCircle2 size={16}/>:<Cable size={16}/>}
        onClick={busy?cancel:check} disabled={disabled} sx={{px:1,borderRadius:'8px'}}>{busy?'取消检查':'检查连接'}</Button>;
  const status=<Typography role="status" variant="caption" sx={{lineHeight:1.6,overflowWrap:'anywhere',
      color:result?.error?'error.main':result?'success.dark':'text.secondary','& code':{fontFamily:mono}}}>
      {busy?'正在检查 WSS 通道…':result?.error??(result?'WSS 通道可达，未尝试 SSH 登录。':'仅检查加密通道，不发送 SSH 账号或密码。')}
      {result?.error===channelFailure&&<> 当前网页来源为 <code>{window.location.origin}</code>。</>}
    </Typography>;
  if(children)return children(action,(busy||result)&&status);
  return <Stack spacing={.75} sx={{bgcolor:'#f5f2fa',borderRadius:'8px',px:1.5,py:1.25}}>
    <Stack direction="row" sx={{alignItems:'center',gap:1,flexWrap:'wrap'}}>
      <Typography component="code" variant="body2" sx={{flex:'1 1 154px',fontSize:12.5,fontFamily:mono,
        overflowWrap:'anywhere',userSelect:'all'}}>{endpoint}</Typography>
      {action}
    </Stack>
    {status}
  </Stack>;
}
