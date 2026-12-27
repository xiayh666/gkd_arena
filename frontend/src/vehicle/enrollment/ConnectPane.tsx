import {useState,type ReactNode} from 'react';
import {Box,Button,Checkbox,Divider,FormControlLabel,MenuItem,Stack,TextField,Typography} from '@mui/material';
import {Cable,Download,FileInput,FileKey2,FileUp,Link2,ShieldCheck} from 'lucide-react';
import type {AgentAddress} from '../registry';
import {Fingerprint,Help,row,Section} from './AccessParts';
import type {AccessProfile} from './profile';
import type {Enrollment} from './useEnrollment';

export type ConnectionOptions={
  saved?:AccessProfile;
  check?:(address:AgentAddress)=>ReactNode;
};

export function TrustInstructions({flow}:{flow:Enrollment}){
  const [browser,choose]=useState(/Firefox\//.test(navigator.userAgent)?'firefox':'chromium');
  return <Section icon={ShieldCheck} title="在这台电脑信任证书">
    <Stack {...row}>
      <TextField select size="small" value={browser} onChange={e=>choose(e.target.value)}
        slotProps={{select:{inputProps:{'aria-label':'浏览器'}}}} sx={{minWidth:155,'& .MuiSelect-select':{py:.85}}}>
        <MenuItem value="firefox">Firefox</MenuItem>
        <MenuItem value="chromium">Chrome / Edge</MenuItem>
        <MenuItem value="other">其他浏览器</MenuItem>
      </TextField>
      <Button size="small" variant="outlined" disabled={!flow.selection?.confirmed||flow.busy}
        startIcon={<Download size={16}/>} onClick={()=>flow.download('root')}>下载根证书</Button>
    </Stack>
    <Help>{browser==='firefox'?
      '打开「设置 → 隐私与安全 → 证书 → 查看证书 → 证书颁发机构」，导入下载的 .crt，只勾选信任其标识网站。':
      browser==='chromium'?'在浏览器设置中搜索「管理证书」，找到本地受信任的证书，导入 .crt。若跳到系统证书库，信任范围可能覆盖其他应用，请先确认。':
      '按浏览器或组织的指引，把 .crt 导入受信任的证书颁发机构，仅授予网站信任。'} 已导入可跳过。换证后请删除旧根。</Help>
  </Section>;
}

export function OpenFile({flow,onFile=flow.file}:{flow:Enrollment;onFile?:(file:File)=>void}){
  return <Button component="label" role="button" size="small" variant={flow.selection?'text':'contained'}
    disabled={flow.busy} startIcon={<FileUp size={16}/>}>
    {flow.selection?'更换文件':'选择接入文件'}
    <input hidden type="file" aria-label="接入文件" accept=".arena-nuc.json,.json,application/json" disabled={flow.busy}
      onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)onFile(file);}}/>
  </Button>;
}

export function ConnectPane({saved,check,flow}:{flow:Enrollment}&ConnectionOptions){
  const {selection,busy}=flow;
  if(!selection)return <Stack spacing={2.5}>
    <Section icon={FileInput} title={saved?'这台 NUC 已保存接入信息':'接入已有 NUC'}>
      <Help>{saved?'可以复核本机记录、重新下载根证书，或导出接入文件给其他调试电脑。换证后请选择新文件。':
        '向管理员索取 .arena-nuc.json 文件。换电脑沿用原证书，无需重装 Agent。首次配置车载 NUC 请选「签发证书」。'}</Help>
      <Stack {...row}>
        {saved&&<Button size="small" variant="outlined" disabled={busy} onClick={()=>flow.saved(saved)}>查看已存证书</Button>}
        <OpenFile flow={flow}/>
      </Stack>
    </Section>
    <Divider/>
    <Section icon={ShieldCheck} title="核对指纹，再导入信任">
      <Help>网页在本机核验证书链、有效期和地址。请用另一条可信渠道向管理员核对根证书指纹。浏览器需要你手动确认信任。</Help>
    </Section>
    <Section icon={Cable} title="检查连接">
      <Help>请先让管理员放行这台电脑的局域网 IP。接入文件不包含 SSH 账号或密码，也不会授予登录权限。</Help>
    </Section>
  </Stack>;
  const {access,source,confirmed}=selection;
  const replacing=saved&&saved.root.trim()!==access.profile.root.trim();
  return <Stack spacing={1.6}>
    <Stack spacing={.75}>
      <Stack {...row}>
        <Typography variant="subtitle2" color="primary.main" sx={{display:'flex',alignItems:'center',gap:1,flex:1}}>
          <FileKey2 size={17}/> {source==='saved'?'已存证书':source==='issued'?'已签发证书':'核对接入信息'}
        </Typography>
        <OpenFile flow={flow}/>
      </Stack>
      <Fingerprint flow={flow}/>
      {replacing&&<Typography variant="body2" color="warning.main">根证书与原记录不同。请确认换证或设备变更后再继续。</Typography>}
      {source!=='saved'&&<FormControlLabel sx={{mx:0,'& .MuiCheckbox-root':{p:.6,ml:-.6,mr:.4}}}
        control={<Checkbox size="small" checked={confirmed} disabled={busy} onChange={(_,value)=>flow.confirm(value)}/>}
        label={<Typography variant="body2" sx={{fontSize:13}}>{source==='issued'?
          '已与 NUC 激活时显示的完整指纹核对一致':'已通过其他渠道向管理员核对完整指纹'}</Typography>}/>}
    </Stack>
    <Divider/>
    <TrustInstructions flow={flow}/>
    {confirmed&&<Box>
      {check?check(access.profile):<Help>信任后，请到正式站的「设备 → NUC」填写上面的地址并检查连接。离线页不会访问局域网。</Help>}
    </Box>}
    <Box sx={{display:'flex',alignItems:'center',gap:1,flexWrap:'wrap'}}>
      {window.location.protocol!=='file:'&&<Button size="small" startIcon={<Link2 size={15}/>}
        disabled={!confirmed||busy} onClick={flow.share}>复制接入链接</Button>}
      <Button size="small" sx={{px:0}} startIcon={<Download size={15}/>} disabled={!confirmed||busy}
        onClick={()=>flow.download('profile')}>导出接入文件</Button>
      <Typography variant="caption" color="text.secondary">仅含地址和公开证书，调试电脑 IP 需单独放行。</Typography>
    </Box>
  </Stack>;
}
