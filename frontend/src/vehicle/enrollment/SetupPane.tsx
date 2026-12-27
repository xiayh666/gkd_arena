import {useLayoutEffect,useState} from 'react';
import {Alert,Box,Button,Checkbox,Divider,FormControlLabel,LinearProgress,MenuItem,Stack,TextField,Typography} from '@mui/material';
import {CircleAlert,Download,FileArchive,Laptop,PackageCheck,Terminal} from 'lucide-react';
import {useCommand} from '../../ui/useCommand';
import {AgentInstaller} from '../AgentUpdatePanel';
import type {Arch} from '../agentUpdate';
import {validOperator} from '../registry';
import {CopyLine,Help,Note,pair,row,Section} from './AccessParts';
import {validOrigin} from './invitation';
import {lanIP} from './profile';
import {downloadSetup,installerKind,officialSite,type SetupAction,type SetupInput} from './setup';
import type {QuickFlow} from './AccessDialog';

const entries={
  install:{title:'首次安装',info:'安装 Agent 时会生成证书并放行当前 SSH 来源 IP。保留已有安装。'},
  allow:{title:'放行新电脑',info:'请从新电脑通过 SSH 直连。仅放行当前来源 IP，沿用原证书。'},
  renew:{title:'更换证书',info:'保留程序、账号和网络规则。各台电脑需重新信任新根证书。'},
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
  const [touched,touch]=useState({host:false,user:false});
  const pane=flow.page;
  // Preserve ordinary form values, but retire work and optional grants on navigation.
  useLayoutEffect(()=>{
    if(pane!=='setup'){cancel();allow(false);fail('');}
  },[pane,cancel]);
  if(pane!=='setup')return null;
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
  if(result)return <Stack spacing={2.5}>
    <Stack direction="row" sx={{alignItems:'center',gap:1.75,py:1.75,px:2,bgcolor:'#f2eef8',borderRadius:'10px',
      '& > svg':{color:'primary.main',flexShrink:0}}}>
      <PackageCheck size={28} strokeWidth={1.7}/>
      <Box sx={{minWidth:0}}>
        <Typography component="h3" sx={{fontSize:15,fontWeight:600,mb:.25}}>文件已交给浏览器下载</Typography>
        <Help>{entries[action].title} · {user.trim()}@{lanIP(host)}{initial?' · '+arch:''}</Help>
      </Box>
    </Stack>
    <Section icon={Terminal} title={format==='ssh'?'在调试电脑上执行':'在 NUC 上执行'}>
      <Help>{format==='ssh'?'在下载目录打开终端，运行下面的命令。核对 SSH 主机后按提示授权。':
        '把文件复制到 NUC，在该目录的 SSH 终端执行。工具会从 SSH 会话识别调试电脑的地址。'}</Help>
      <CopyLine flow={flow} name="执行命令" value={result.command}/>
      <Box component="details" sx={{fontSize:13,color:'text.secondary','& summary':{cursor:'pointer',mb:.5}}}>
        <summary>核对文件 SHA-256</summary>
        <Help>{result.filename}</Help>
        <CopyLine flow={flow} name="文件摘要" value={result.digest}/>
      </Box>
    </Section>
    <Divider/>
    <Section icon={Laptop} title="回到浏览器核对指纹">
      <Help>{format==='ssh'?'安装完成后会自动打开接入页。若未打开，请点击终端里的链接。':'完成后打开终端里的接入链接。'}
        首次接入时，请核对终端显示的完整指纹，再导入证书。</Help>
    </Section>
    {flow.actions(<Button size="small" onClick={()=>{flow.clear();show(undefined);}}>修改配置</Button>)}
  </Stack>;
  const invalidHost=touched.host&&!!host&&!lanIP(host);
  const invalidUser=touched.user&&!!user&&!validOperator(user.trim());
  const preview=initial&&origin!==officialSite;
  return <Stack spacing={1.75}>
    <Box sx={pair}>
      <TextField size="small" value={host} label="NUC 局域网 IP" placeholder="192.168.1.20" disabled={busy}
        slotProps={{inputLabel:{shrink:true},htmlInput:attrs}} onChange={e=>{setHost(e.target.value);allow(false);fail('');}}
        onBlur={()=>touch(t=>({...t,host:true}))} error={invalidHost} helperText={invalidHost?'请填写单个内网 IP。':undefined}/>
      <TextField size="small" value={user} label="普通 SSH 用户名" placeholder="有 sudo 权限的普通账号" disabled={busy}
        slotProps={{inputLabel:{shrink:true},htmlInput:attrs}} onChange={e=>{setUser(e.target.value);fail('');}}
        onBlur={()=>touch(t=>({...t,user:true}))} error={invalidUser} helperText={invalidUser?'请使用普通账号，不能用 root。':undefined}/>
      <TextField select size="small" label="操作" value={action} disabled={busy}
        onChange={e=>{setAction(e.target.value as SetupAction);allow(false);fail('');}}>
        {Object.entries(entries).map(([key,{title}])=><MenuItem key={key} value={key}>{title}</MenuItem>)}
      </TextField>
      {initial&&<TextField select size="small" label="NUC 架构" value={arch} disabled={busy}
        onChange={e=>{setArch(e.target.value as Arch);choose(undefined);fail('');}}>
        <MenuItem value="amd64">x86_64 · Intel / AMD</MenuItem>
        <MenuItem value="arm64">aarch64 · ARM64</MenuItem>
      </TextField>}
      <TextField select size="small" label="运行位置" value={format} disabled={busy} sx={initial?{gridColumn:'1/-1'}:{}}
        onChange={e=>{setFormat(e.target.value as SetupInput['format']);fail('');}}>
        <MenuItem value="ssh">调试电脑 · Linux / macOS，通过 SSH</MenuItem>
        <MenuItem value="nuc">直接在 NUC 运行 · 单文件</MenuItem>
      </TextField>
    </Box>
    <Stack spacing={1}>
      <Help>{entries[action].info}</Help>
      {action==='allow'&&<Help>{existing?'已附上核对过的公开证书。车端确认与现有服务一致后才会放行。':
        '旧版手动安装的设备，请先在「接入已有设备」导入接入文件并核对指纹。'}</Help>}
      {!initial&&<Note icon={CircleAlert} tone="warning">执行后会断开现有调试会话。请先安全停机。</Note>}
      {initial&&kind==='preview'&&<Note tone="warning" icon={CircleAlert}>本机使用开发包，仅支持手动更新。</Note>}
      {initial&&kind==='file'&&<Stack {...row}>
        <Button component="label" size="small" disabled={busy} variant="outlined" startIcon={<FileArchive size={15}/>}>
          {file?.name??'选择官方安装包 .tar.gz'}
          <input hidden type="file" accept=".tar.gz" disabled={busy} onChange={e=>{choose(e.target.files?.[0]);fail('');}}/>
        </Button>
        <Help>请从正式站下载对应架构的安装包。</Help>
      </Stack>}
      {preview&&<FormControlLabel
        control={<Checkbox size="small" checked={allowOrigin} disabled={busy} onChange={(_,value)=>allow(value)}/>}
        label={'同时允许 '+origin+' 访问新设备（默认仅正式站）'}/>}
      {initial&&kind==='hosted'&&<Box><AgentInstaller/></Box>}
    </Stack>
    {busy&&<LinearProgress aria-label="正在生成安装文件"/>}
    {error&&<Alert severity="error">{error}</Alert>}
    {flow.actions(<>
      <Typography variant="caption" sx={{mr:'auto',flex:'1 1 140px',lineHeight:1.6,color:'text.secondary'}}>
        仅生成文件，不会连接车辆。密码在终端输入。
      </Typography>
      <Button variant="contained" size="small" disabled={!busy&&!ready} onClick={busy?cancel:build}
        startIcon={!busy&&<Download size={16}/>}>{busy?'取消生成':initial?'生成安装文件':'生成维护文件'}</Button>
    </>)}
  </Stack>;
}
