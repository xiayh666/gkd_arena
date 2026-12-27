import {useRef,useState,type ReactNode} from 'react';
import {Box,Button,ButtonBase,Checkbox,Divider,FormControlLabel,MenuItem,Stack,TextField,Typography} from '@mui/material';
import {Download,FileJson2,FileKey2,FileUp,Link2,ShieldCheck,ShieldAlert,Upload} from 'lucide-react';
import type {AgentAddress} from '../registry';
import {Fingerprint,Help,Note,row,Section} from './AccessParts';
import type {AccessProfile} from './profile';
import type {Enrollment} from './useEnrollment';

export type ConnectionOptions={
  saved?:AccessProfile;
  check?:(address:AgentAddress)=>ReactNode;
};

export function TrustInstructions({flow}:{flow:Enrollment}){
  const [browser,choose]=useState(/Firefox\//.test(navigator.userAgent)?'firefox':'chromium');
  return <Stack spacing={1}>
    <Stack {...row}>
      <Typography component="h3" sx={{mr:'auto',fontSize:14,fontWeight:600}}>首次信任证书</Typography>
      <TextField select size="small" value={browser} onChange={e=>choose(e.target.value)}
        slotProps={{select:{inputProps:{'aria-label':'浏览器'}}}} sx={{minWidth:145,'&& .MuiInputBase-root':{minHeight:34},'& .MuiSelect-select':{py:.75,fontSize:13}}}>
        <MenuItem value="firefox">Firefox</MenuItem>
        <MenuItem value="chromium">Chrome / Edge</MenuItem>
        <MenuItem value="other">其他浏览器</MenuItem>
      </TextField>
      <Button size="small" variant="outlined" disabled={!flow.selection?.confirmed||flow.busy}
        startIcon={<Download size={16}/>} onClick={()=>flow.download('root')}>下载根证书</Button>
    </Stack>
    <Help>{browser==='firefox'?
      '在「设置 → 隐私与安全 → 证书 → 查看证书 → 证书颁发机构」导入 .crt，只勾选信任其标识网站。':
      browser==='chromium'?'在设置中搜索「管理证书」，把 .crt 导入本地受信任的证书。若使用系统证书库，信任范围可能覆盖其他应用，请先确认。':
      '按浏览器或组织的指引，把 .crt 导入受信任的证书颁发机构，仅授予网站信任。'} 已导入可跳过，换证后请删除旧根。</Help>
  </Stack>;
}

export function OpenFile({flow,onFile=flow.file}:{flow:Enrollment;onFile?:(file:File)=>void}){
  const input=useRef<HTMLInputElement>(null);
  const [drag,highlight]=useState(false);
  const pick=()=>input.current?.click();
  return <>
    <input ref={input} hidden type="file" aria-label="接入文件" accept=".arena-nuc.json,.json,application/json" disabled={flow.busy}
      onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)onFile(file);}}/>
    {flow.selection?<Button disabled={flow.busy} size="small" startIcon={<FileUp size={16}/>} onClick={pick}>更换文件</Button>:
      <ButtonBase onClick={pick} disabled={flow.busy} aria-label="选择接入文件"
        onDragOver={e=>{e.preventDefault();highlight(true);}}
        onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))highlight(false);}}
        onDrop={e=>{
          e.preventDefault();
          highlight(false);
          if(!flow.busy&&e.dataTransfer.files.length===1)onFile(e.dataTransfer.files[0]);
        }}
        sx={{display:'flex',alignItems:'center',gap:{xs:1.5,sm:2},textAlign:'left',px:{xs:2,sm:2.75},py:2.5,width:'100%',
          border:'1px dashed',borderColor:drag?'primary.main':'#bbb0d0',borderRadius:'10px',bgcolor:drag?'#ede6fb':'#f8f5fc',
          color:'primary.main',transition:t=>t.transitions.create(['background-color','border-color']),
          '&:hover':{bgcolor:'#f1ebfa',borderColor:'primary.main'},'& > svg':{flexShrink:0}}}>
        <FileJson2 size={30} strokeWidth={1.6}/>
        <Box component="span" sx={{display:'grid',gap:.5,flex:1}}>
          <Typography component="span" variant="body2" sx={{fontWeight:600,color:'text.primary'}}>选择接入文件</Typography>
          <Typography component="span" color="text.secondary" sx={{fontSize:13}}>拖入 .arena-nuc.json，或点击选择</Typography>
        </Box>
        <Upload size={18}/>
      </ButtonBase>}
  </>;
}

export function ShareAccess({flow}:{flow:Enrollment}){
  const disabled=!flow.selection?.confirmed||flow.busy;
  return <Stack {...row}>
    {window.location.protocol!=='file:'&&<Button size="small" startIcon={<Link2 size={15}/>}
      disabled={disabled} onClick={flow.share}>复制接入链接</Button>}
    <Button size="small" startIcon={<Download size={15}/>} disabled={disabled}
      onClick={()=>flow.download('profile')}>导出接入文件</Button>
  </Stack>;
}

export function ConnectPane({saved,check,flow}:{flow:Enrollment}&ConnectionOptions){
  const {selection,busy}=flow;
  if(!selection)return <Stack spacing={2.75}>
    <Section icon={FileKey2} title={saved?'已保存接入信息':'导入接入文件'}>
      <Help>{saved?'可从本机记录重新下载证书，或导出接入文件给其他电脑。设备换证后请导入新文件。':
        '向管理员索取接入文件。已有设备换电脑时可以沿用原证书，新设备可在「签发证书」中申请。'}</Help>
      {saved&&<Button size="small" sx={{alignSelf:'start'}} variant="outlined" disabled={busy} onClick={()=>flow.saved(saved)}>查看已存证书</Button>}
      <OpenFile flow={flow}/>
    </Section>
    <Divider/>
    <Section icon={ShieldCheck} title="首次使用这台电脑">
      <Help>请管理员放行这台电脑的局域网 IP。文件只包含地址和公开证书，SSH 账号和密码需另行填写。</Help>
      <Help>网页会在本机核验证书。请通过其他可信渠道核对完整指纹，再手动导入浏览器。</Help>
    </Section>
  </Stack>;
  const {access,source,confirmed}=selection;
  const replacing=saved&&saved.root.trim()!==access.profile.root.trim();
  return <Stack spacing={1.75}>
    <Stack spacing={.75}>
      <Stack {...row}>
        <Typography variant="subtitle2" sx={{display:'flex',alignItems:'center',gap:1,flex:1,fontWeight:600}}>
          <FileKey2 size={17}/> {source==='saved'?'已存证书':source==='issued'?'已签发证书':'核对接入信息'}
        </Typography>
        <OpenFile flow={flow}/>
      </Stack>
      <Fingerprint flow={flow}/>
      {replacing&&<Note tone="warning" icon={ShieldAlert}>根证书与原记录不同。请确认换证或设备变更后再继续。</Note>}
      {source!=='saved'&&<FormControlLabel
        control={<Checkbox size="small" checked={confirmed} disabled={busy} onChange={(_,value)=>flow.confirm(value)}/>}
        label={source==='issued'?'已与 NUC 激活时显示的完整指纹核对一致':'已通过其他渠道向管理员核对完整指纹'}/>}
    </Stack>
    <Divider/>
    <TrustInstructions flow={flow}/>
    {confirmed&&(check?check(access.profile):<Help>请到正式站「设备 → NUC」填写上面的地址并检查连接。离线页不会访问局域网。</Help>)}
    <ShareAccess flow={flow}/>
  </Stack>;
}
