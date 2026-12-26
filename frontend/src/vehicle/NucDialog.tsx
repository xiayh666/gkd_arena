import {useTaskSlot} from '../ui/useTaskSlot';
import {useState} from 'react';
import {Alert,Box,Button,Dialog,DialogActions,DialogContent,DialogTitle,Divider,TextField,Typography} from '@mui/material';
import {saveDevice,validateDevice,type Nuc} from './registry';

type Props={scope:string;devices:Nuc[];device?:Nuc;onClose:()=>void;onSaved:(d:Nuc)=>void};
export default function NucDialog({scope,devices,device,onClose,onSaved}:Props){
  const [entry,setEntry]=useState<Nuc>(()=>device??{id:crypto.randomUUID(),name:'',host:'',port:17904,user:'',revision:''});
  const [password,update]=useState('');
  const [busy,disable]=useState(false);
  const [error,fail]=useState('');
  const patch=(change:Partial<Nuc>)=>{fail('');setEntry(prev=>({...prev,...change}));};
  const changed=device&&(device.user!==entry.user||device.host!==entry.host||device.port!==entry.port);
  const save = useTaskSlot();
  async function submit(){
    if(busy)return;
    const d={...entry,name:entry.name.trim(),user:entry.user.trim(),host:entry.host.trim()};
    const issue=validateDevice(d);
    if(issue)return fail(issue);
    if(devices.some(n=>n.id!==entry.id&&n.name===d.name))return fail('已有同名 NUC，请更换名称');
    disable(true);
    await save.start(saveDevice(scope, d, password, device), {
      success: onSaved,
      failure(error) { fail(error.message || '无法保存设备'); disable(false); },
    });
  }
  const heading={gridColumn:'1/-1',color:'primary.main',fontWeight:600};
  return <Dialog open onClose={()=>{if(!busy)onClose();}} maxWidth="sm" fullWidth
    slotProps={{paper:{sx:{borderRadius:'12px',maxHeight:'calc(100dvh - 48px)'}}}}>
    <DialogTitle>{device?'编辑 NUC':'添加 NUC'}</DialogTitle>
    <DialogContent dividers>
      <Box component="form" id="nuc-form" autoComplete="off" onSubmit={e=>{e.preventDefault();void submit();}}
        sx={{py:1,display:'grid',gridTemplateColumns:{xs:'1fr',sm:'minmax(0,2fr) minmax(0,1fr)'},gap:2,'& .MuiOutlinedInput-root':{borderRadius:'8px'}}}>
        <Typography variant="subtitle2" sx={heading}>设备</Typography>
        <TextField size="small" label="设备名称" autoFocus required value={entry.name} placeholder="车载 NUC" sx={{gridColumn:'1/-1'}} onChange={e=>patch({name:e.target.value})} slotProps={{htmlInput:{maxLength:64}}}/>
        <TextField size="small" label="IP 或主机名" required value={entry.host} onChange={e=>patch({host:e.target.value})} placeholder="robot.local"/>
        <TextField size="small" label="Agent 端口" type="number" required value={entry.port||''} onChange={e=>patch({port:Number(e.target.value)})} slotProps={{htmlInput:{min:1,max:65535}}}/>
        <Divider sx={{gridColumn:'1/-1'}}/>
        <Typography variant="subtitle2" sx={heading}>SSH 自动登录</Typography>
        <Box sx={{gridColumn:'1/-1',display:'grid',gap:2,gridTemplateColumns:{xs:'1fr',sm:'repeat(2,minmax(0,1fr))'}}}>
          <TextField size="small" label="SSH 用户名" required autoComplete="off" value={entry.user} onChange={e=>patch({user:e.target.value})}/>
          <TextField size="small" label="SSH 密码" required={!device||changed} type="password" autoComplete="new-password" value={password}
            placeholder={device&&!changed?'留空保留原密码':'请输入密码'} onChange={e=>{fail('');update(e.target.value);}}/>
        </Box>
        <Typography variant="caption" color="text.secondary" sx={{gridColumn:'1/-1'}}>
          SSH 密码会明文保存在当前浏览器中，请仅在可信电脑上使用。
        </Typography>
        {changed&&<Alert severity="info" sx={{gridColumn:'1/-1'}}>目标已变更，请重新填写 SSH 密码。</Alert>}
        {error&&<Alert severity="error" sx={{gridColumn:'1/-1'}}>{error}</Alert>}
      </Box>
    </DialogContent>
    <DialogActions><Button disabled={busy} onClick={onClose}>取消</Button><Button disabled={busy} variant="contained" type="submit" form="nuc-form">{device?'保存':'添加'}</Button></DialogActions>
  </Dialog>;
}
