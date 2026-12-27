import {useState,type ClipboardEvent} from 'react';
import {Alert,Box,Button,Dialog,DialogContent,Divider,Stack,TextField,Typography} from '@mui/material';
import {HardDrive,KeyRound,ShieldCheck,ShieldAlert} from 'lucide-react';
import {useServices} from '../ui/Application';
import {defaultAgentPort,parseAgentAddress,sameAuthority,type Nuc} from './registry';
import {inset,WindowFooter,WindowHeading,windowPaper} from './enrollment/Window';
import {Note,pair,Section} from './enrollment/AccessParts';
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
  const close=()=>{if(!busy)onClose();};
  const certificate=entry.access;
  return <Dialog open onClose={close} maxWidth={false} aria-labelledby="nuc-editor-title"
    slotProps={{paper:{sx:{...windowPaper,width:628}}}}>
    <WindowHeading id="nuc-editor-title" icon={HardDrive} onClose={close} disabled={busy}
      action={<Button size="small" type="button" disabled={busy} startIcon={<ShieldCheck size={16}/>}
        sx={{ml:'auto','& .MuiButton-startIcon':{display:{xs:'none',sm:'inherit'}}}} onClick={()=>showAccess(true)}>证书与接入</Button>}>
      {device?'编辑 NUC':'添加 NUC'}
    </WindowHeading>
    <DialogContent dividers sx={{px:inset,py:{xs:1.75,sm:2.5},minHeight:0,overscrollBehavior:'contain'}}>
      <Box component="form" id="nuc-form" autoComplete="off" onSubmit={e=>{e.preventDefault();void submit();}}
        sx={{display:'grid',gap:{xs:1.5,sm:2.25},minWidth:0,overflowWrap:'anywhere'}}>
        <TextField size="small" label="设备名称" autoFocus={!prefill} required value={entry.name} placeholder="车载 NUC"
          onChange={e=>patch({name:e.target.value})} slotProps={{inputLabel:{shrink:true},htmlInput:{maxLength:64}}}/>
        <Stack spacing={1.25}>
          <Box sx={{...pair,gridTemplateColumns:'minmax(0,1fr) clamp(96px,25%,142px)',gap:{xs:1,sm:2}}}>
            <TextField size="small" label="IP 或主机名" required value={entry.host} placeholder="192.168.1.20 或 robot.local"
              onChange={e=>patch({host:e.target.value})} onBlur={()=>{if(address&&entry.host!==address.host)patch(address);}}
              slotProps={{inputLabel:{shrink:true},htmlInput:{maxLength:300,autoCapitalize:'none',spellCheck:false,onPaste:(e:ClipboardEvent<HTMLInputElement>)=>{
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
          </Box>
          {certificate&&<Note icon={ShieldCheck} tone={certificate.expires-Date.now()<30*86400000?'warning':'neutral'}>
            {certificate.expires<=Date.now()?'证书已过期，请换证。':
              '证书有效至 '+new Date(certificate.expires).toLocaleDateString('zh-CN')+'。请确认浏览器已信任该证书。'}
          </Note>}
          {address?.port===22&&<Note tone="warning">22 通常用于 SSH。请核对 Agent 端口，默认 {defaultAgentPort}。</Note>}
          {address?(!access&&<ChannelCheck address={address} disabled={busy}
            checked={prefill?.checked&&address.host===prefill.host&&address.port===prefill.port}/>):
            entry.host?<Typography variant="caption" color="error">
              请核对地址和端口。IPv6 带端口时请用方括号，例如 [fd10::2]:17904。
            </Typography>:<Note>支持内网 IP 和主机名，也可以粘贴完整的 HTTPS 或 WSS 地址。</Note>}
        </Stack>
        <Divider/>
        <Section icon={KeyRound} title="SSH 自动登录">
          <Box sx={pair}>
            <TextField size="small" label="SSH 用户名" autoFocus={!!prefill} required autoComplete="off" value={entry.user} onChange={e=>patch({user:e.target.value})}/>
            <TextField size="small" label="SSH 密码" required={!device||changed} type="password" slotProps={{inputLabel:{shrink:true}}} autoComplete="new-password" value={password}
              placeholder={device&&!changed?'留空保留原密码':'请输入密码'} onChange={e=>{fail('');update(e.target.value);}}/>
          </Box>
          <Note icon={ShieldAlert} tone="warning">SSH 密码会明文保存在当前浏览器中，请仅在可信电脑上使用。</Note>
          {changed&&<Alert severity="info">连接目标或信任根已变更，请重新填写 SSH 密码。</Alert>}
        </Section>
        {error&&<Alert severity="error">{error}</Alert>}
      </Box>
    </DialogContent>
    <WindowFooter>
      <Button disabled={busy} onClick={onClose}>取消</Button>
      <Button disabled={busy} variant="contained" type="submit" form="nuc-form">{device?'保存':'添加'}</Button>
    </WindowFooter>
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
