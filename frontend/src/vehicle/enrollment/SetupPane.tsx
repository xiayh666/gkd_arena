import {useState} from 'react';
import {Alert,Box,Button,Checkbox,Divider,FormControlLabel,LinearProgress,MenuItem,Stack,TextField,Typography} from '@mui/material';
import {Download,FileArchive,Laptop,PackageCheck,Settings2,Terminal} from 'lucide-react';
import {useCommand} from '../../ui/useCommand';
import {AgentInstaller} from '../AgentUpdatePanel';
import type {Arch} from '../agentUpdate';
import {validOperator} from '../registry';
import {CopyLine,Help,pair,row,Section} from './AccessParts';
import {validOrigin} from './invitation';
import {lanIP} from './profile';
import {downloadSetup,installerKind,officialSite,type SetupAction,type SetupInput} from './setup';
import type {QuickFlow} from './AccessDialog';

const entries={
  install:{title:'首次安装',info:'自动生成密钥和证书，安装 Agent，放行当前 SSH 来源 IP。已有安装会保留。'},
  allow:{title:'放行新电脑',info:'请管理员从新电脑直连。沿用已有证书，仅添加当前来源 IP。'},
  renew:{title:'更换证书',info:'保留程序、账号和网络规则。换证后，各台电脑需要重新信任新的根证书。'},
};
const attrs={autoComplete:'off',spellCheck:false,autoCapitalize:'none'};

export default function SetupPane({flow}:{flow:QuickFlow}){
  const origin=window.location.origin;
  const verified=flow.selection?.confirmed?flow.selection.access:undefined;
  const {busy,submit,cancel}=useCommand();
  const [host,setHost]=useState(verified?.profile.host??'');
  const [user,setUser]=useState('');
  const [arch,setArch]=useState<Arch>('amd64');
  const [action,setAction]=useState<SetupAction>(verified?'allow':'install');
  const [format,setFormat]=useState<SetupInput['format']>(/Windows/.test(navigator.userAgent)?'nuc':'ssh');
  const [allowOrigin,allow]=useState(false);
  const [file,choose]=useState<File>();
  const [result,show]=useState<{filename:string;command:string;digest:string}>();
  const [error,fail]=useState('');
  const initial=action==='install';
  const existing=action==='allow'&&verified?.profile.host===lanIP(host)?verified:undefined;
  const kind=installerKind(arch);
  const ready=!!lanIP(host)&&validOperator(user.trim())&&validOrigin(origin)&&(!initial||kind!=='file'||!!file);
  const build=()=>{
    if(!ready||busy)return;
    flow.clear();
    fail('');
    void submit(downloadSetup({host,user:user.trim(),arch,action,format,origin,allowOrigin,existing},file),{
      success:show,failure:e=>fail(e.message||'暂时无法准备安装文件，请重试。'),
    });
  };
  if(result)return <Stack spacing={2}>
    <Section icon={PackageCheck} title="文件已交给浏览器下载">
      <Typography variant="body2" sx={{fontWeight:600}}>{result.filename}</Typography>
      <Help>{entries[action].title} · {user.trim()}@{lanIP(host)}{initial?' · '+arch:''}</Help>
    </Section>
    <Section icon={Terminal} title={format==='ssh'?'在调试电脑执行一次':'在 NUC 上执行一次'}>
      <Help>{format==='ssh'?'在下载目录打开终端，执行下面的命令。按系统提示核对 SSH 主机并授权。':
        '把文件复制到 NUC，在该目录的 SSH 终端执行。工具将从 SSH 会话识别调试电脑的地址。'}</Help>
      <CopyLine flow={flow} name="执行命令" value={result.command}/>
      <Box component="details" sx={{fontSize:13,color:'text.secondary','& summary':{cursor:'pointer',mb:.5}}}>
        <summary>核对文件 SHA-256</summary>
        <CopyLine flow={flow} name="文件摘要" value={result.digest}/>
      </Box>
    </Section>
    <Divider/>
    <Section icon={Laptop} title="回到浏览器">
      <Help>{format==='ssh'?'完成后会自动打开接入页。浏览器没有打开时，点击终端里的链接。':'完成后打开终端里的接入链接。'}
        核对终端给出的指纹。浏览器首次信任需要你确认。</Help>
    </Section>
    <Box><Button size="small" onClick={()=>{flow.clear();show(undefined);}}>修改配置</Button></Box>
  </Stack>;
  return <Stack spacing={1.75}>
    <Section title="车载 NUC" icon={Settings2}>
      <Box sx={pair}>
        <TextField size="small" value={host} label="NUC 局域网 IP" placeholder="例如 192.168.1.20" disabled={busy}
          slotProps={{htmlInput:attrs}} onChange={e=>setHost(e.target.value)} error={!!host&&!lanIP(host)}/>
        <TextField size="small" value={user} label="普通 SSH 用户名" placeholder="有 sudo 权限的普通账号" disabled={busy}
          slotProps={{htmlInput:attrs}} onChange={e=>setUser(e.target.value)} error={!!user&&!validOperator(user.trim())}/>
        <TextField select size="small" label="操作" value={action} disabled={busy}
          onChange={e=>{setAction(e.target.value as SetupAction);allow(false);fail('');}}>
          {Object.entries(entries).map(([key,{title}])=><MenuItem key={key} value={key}>{title}</MenuItem>)}
        </TextField>
        {initial&&<TextField select size="small" label="NUC 架构" value={arch} disabled={busy}
          onChange={e=>{setArch(e.target.value as Arch);choose(undefined);fail('');}}>
          <MenuItem value="amd64">x86_64 · Intel / AMD</MenuItem>
          <MenuItem value="arm64">aarch64 · ARM64</MenuItem>
        </TextField>}
      </Box>
      <Help>{entries[action].info}</Help>
      {action==='allow'&&<Help>{existing?'会附上刚才核对的公开证书。车端确认与现有服务一致后才会放行。':
        '旧版手动安装的设备，请先在「接入已有设备」导入接入文件并核对指纹。'}</Help>}
      {!initial&&<Typography variant="caption" color="warning.main">会中断现有调试会话。请先安全停机，在维护窗口操作。</Typography>}
      {initial&&kind==='preview'&&<Typography variant="caption" color="warning.main">本机开发包，仅支持手动更新。正式站使用发行包。</Typography>}
      {initial&&kind==='file'&&<Stack {...row}>
        <Button component="label" size="small" disabled={busy} variant="outlined" startIcon={<FileArchive size={15}/>}>
          {file?.name??'选择官方安装包 .tar.gz'}
          <input hidden type="file" accept=".tar.gz" disabled={busy} onChange={e=>choose(e.target.files?.[0])}/>
        </Button>
        <Help>本地没有预置包，请从正式站下载。</Help>
      </Stack>}
      {initial&&origin!==officialSite&&<FormControlLabel sx={{mx:0,'& .MuiCheckbox-root':{p:.5,ml:-.5,mr:.4}}}
        control={<Checkbox size="small" checked={allowOrigin} disabled={busy} onChange={(_,value)=>allow(value)}/>}
        label={<Typography variant="body2" sx={{fontSize:13}}>同时允许 {origin} 访问新设备</Typography>}/>}
    </Section>
    <Divider/>
    <Section title="执行方式" icon={Terminal}>
      <TextField select size="small" label="运行位置" value={format} disabled={busy}
        onChange={e=>setFormat(e.target.value as SetupInput['format'])}>
        <MenuItem value="ssh">调试电脑 · Linux / macOS，通过 SSH</MenuItem>
        <MenuItem value="nuc">直接在 NUC 运行 · 单文件</MenuItem>
      </TextField>
      <Help>{format==='ssh'?'在下载目录执行一条命令，自动传输并打开接入页。':'把生成的文件复制到车端，运行后点击接入链接。'}
        密码只在终端输入。仅生成文件不会连接车辆。</Help>
      {initial&&origin!==officialSite&&!allowOrigin&&<Help>新设备仅允许正式站访问。本机可先查看接入资料。</Help>}
      {busy&&<LinearProgress aria-label="正在生成安装文件"/>}
      {error&&<Alert severity="error">{error}</Alert>}
      {initial&&<Box><AgentInstaller/></Box>}
      {flow.actions(<Button variant="contained" size="small" disabled={!busy&&!ready} onClick={busy?cancel:build}
        startIcon={!busy&&<Download size={16}/>}>{busy?'取消生成':initial?'生成安装文件':'生成维护文件'}</Button>)}
    </Section>
  </Stack>;
}
