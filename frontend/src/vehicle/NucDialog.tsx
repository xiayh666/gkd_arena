import {useState,type ClipboardEvent} from 'react';
import {Alert,Box,Button,Dialog,DialogActions,DialogContent,DialogTitle,Divider,Stack,TextField,Typography} from '@mui/material';
import {ShieldCheck} from 'lucide-react';
import {useServices} from '../ui/Application';
import {defaultAgentPort,parseAgentAddress,sameAuthority,type Nuc} from './registry';
import AccessDialog from './enrollment/AccessDialog';
import type {Prefill} from './enrollment/QuickConnect';
import {AgentInstaller} from './AgentUpdatePanel';
import ChannelCheck from './ChannelCheck';
import type {Devices} from './useDevices';

type Props={registry:Devices;device?:Nuc;prefill?:Prefill;onClose:()=>void;onSaved:(d:Nuc)=>void};
export default function NucDialog({registry,device,prefill,onClose,onSaved}:Props){
  const app=useServices();
  const [access,showAccess]=useState(false);
  const [entry,setEntry]=useState<Nuc>(()=>{
    const initial=device??{id:crypto.randomUUID(),name:prefill?'NUC '+prefill.host:'',host:'',port:defaultAgentPort,user:'',revision:''};
    return prefill?{...initial,host:prefill.host,port:prefill.port,...(prefill.access?{access:prefill.access}:{})}:initial;
  });
  const [password,update]=useState('');
  const busy=!!registry.writing;
  const [error,fail]=useState('');
  const address=parseAgentAddress(entry.host,entry.port);
  const patch=(change:Partial<Nuc>)=>{
    const next={...entry,...change};
    const target=parseAgentAddress(next.host,next.port);
    const moved=address?.host!==target?.host||address?.port!==target?.port;
    if(moved&&!change.access)delete next.access;
    if(next.user!==entry.user||moved||!sameAuthority(entry,next))update('');
    fail('');
    setEntry(next);
  };
  const changed=device&&(device.user!==entry.user||device.host.toLowerCase()!==address?.host||device.port!==address?.port||!sameAuthority(entry,device));
  async function submit(){
    if(busy)return;
    if(!address)return fail('请核对 NUC 地址和 Agent 端口。');
    const result=await registry.save({...entry,...address},password,device);
    if(result?._tag==='Success')onSaved(result.success);
    else if(result)fail(result.failure.message);
  }
  const heading={gridColumn:'1/-1',color:'primary.main',fontWeight:600};
  return <Dialog open onClose={()=>{if(!busy)onClose();}} maxWidth="sm" fullWidth
    slotProps={{paper:{sx:{borderRadius:'12px',maxHeight:'calc(100dvh - 48px)'}}}}>
    <DialogTitle>{device?'编辑 NUC':'添加 NUC'}</DialogTitle>
    <DialogContent dividers>
      <Box component="form" id="nuc-form" autoComplete="off" onSubmit={e=>{e.preventDefault();void submit();}}
        sx={{py:1,display:'grid',gridTemplateColumns:{xs:'1fr',sm:'minmax(0,2fr) minmax(0,1fr)'},gap:2,'& .MuiOutlinedInput-root':{borderRadius:'8px'}}}>
        <Stack direction="row" sx={{gridColumn:'1/-1',alignItems:'center',justifyContent:'space-between',gap:1}}>
          <Typography variant="subtitle2" sx={heading}>设备</Typography>
          <Button size="small" type="button" disabled={busy} startIcon={<ShieldCheck size={16}/>}
            sx={{borderRadius:'8px',px:1}} onClick={()=>showAccess(true)}>证书与接入</Button>
        </Stack>
        <TextField size="small" label="设备名称" autoFocus={!prefill} required value={entry.name} placeholder="车载 NUC" sx={{gridColumn:'1/-1'}} onChange={e=>patch({name:e.target.value})} slotProps={{htmlInput:{maxLength:64}}}/>
        <TextField size="small" label="IP 或主机名" required value={entry.host} placeholder="192.168.1.20 或 robot.local"
          onChange={e=>patch({host:e.target.value})} onBlur={()=>{if(address&&entry.host!==address.host)patch(address);}}
          slotProps={{htmlInput:{maxLength:300,autoCapitalize:'none',spellCheck:false,onPaste:(e:ClipboardEvent<HTMLInputElement>)=>{
            const text=e.clipboardData.getData('text/plain');
            if(!text)return;
            e.preventDefault();
            const pasted=parseAgentAddress(text,entry.port);
            if(pasted)patch(pasted);
            else{
              patch({host:''});
              fail('地址格式不正确。请粘贴 IP、主机名或 Agent 的 HTTPS、WSS 地址，去掉账号、密码和查询参数。');
            }
          }}}}/>
        <TextField size="small" label="Agent 端口" type="number" required value={entry.port||''} onChange={e=>patch({port:Number(e.target.value)})} slotProps={{htmlInput:{min:1,max:65535}}}/>
        <Box sx={{gridColumn:'1/-1',mt:-.75,display:'grid',gap:1}}>
          {entry.access?<Typography variant="caption" color={entry.access.expires-Date.now()<30*86400000?'warning.main':'text.secondary'}>
            {entry.access.expires<=Date.now()?'接入文件中的证书已过期，请换证。':
              '接入文件中的证书有效期至 '+new Date(entry.access.expires).toLocaleDateString('zh-CN')+'，请确认已在浏览器导入信任。'}
          </Typography>:<Typography variant="caption" color="text.secondary">
            局域网可直接填写 IPv4、IPv6 或内网域名。证书须受浏览器信任且与地址匹配。
          </Typography>}
          {address?.port===22&&<Typography variant="caption" color="warning.main">
            22 通常用于 SSH。请核对 Agent 的 HTTPS 端口，默认 {defaultAgentPort}。
          </Typography>}
          {address?(!access&&<ChannelCheck address={address} disabled={busy} checked={prefill?.checked&&address.host===prefill.host&&address.port===prefill.port}/>):entry.host&&<Typography variant="caption" color="error">
            请核对地址和端口。带端口的 IPv6 请用方括号，例如 [fd10::2]:17904。
          </Typography>}
        </Box>
        <Divider sx={{gridColumn:'1/-1'}}/>
        <Typography variant="subtitle2" sx={heading}>SSH 自动登录</Typography>
        <Box sx={{gridColumn:'1/-1',display:'grid',gap:2,gridTemplateColumns:{xs:'1fr',sm:'repeat(2,minmax(0,1fr))'}}}>
          <TextField size="small" label="SSH 用户名" autoFocus={!!prefill} required autoComplete="off" value={entry.user} onChange={e=>patch({user:e.target.value})}/>
          <TextField size="small" label="SSH 密码" required={!device||changed} type="password" autoComplete="new-password" value={password}
            placeholder={device&&!changed?'留空保留原密码':'请输入密码'} onChange={e=>{fail('');update(e.target.value);}}/>
        </Box>
        <Typography variant="caption" color="text.secondary" sx={{gridColumn:'1/-1'}}>
          SSH 密码会明文保存在当前浏览器中，请仅在可信电脑上使用。
        </Typography>
        {changed&&<Alert severity="info" sx={{gridColumn:'1/-1'}}>连接目标或信任根已变更，请重新填写 SSH 密码。</Alert>}
        {error&&<Alert severity="error" sx={{gridColumn:'1/-1'}}>{error}</Alert>}
      </Box>
    </DialogContent>
    <DialogActions><Button disabled={busy} onClick={onClose}>取消</Button><Button disabled={busy} variant="contained" type="submit" form="nuc-form">{device?'保存':'添加'}</Button></DialogActions>
    {access&&<AccessDialog app={app} host={address?.host} user={entry.user} saved={entry.access?.profile}
      renew={!!device||!!entry.access} installer={<AgentInstaller/>} check={target=><ChannelCheck address={target}/>}
      onClose={()=>showAccess(false)} onApply={({profile,expires})=>{
        const target=parseAgentAddress(profile.host,profile.port);
        if(!target)return;
        patch({...target,name:entry.name||('NUC '+profile.host),access:{profile,expires}});
        showAccess(false);
      }}/>}
  </Dialog>;
}
