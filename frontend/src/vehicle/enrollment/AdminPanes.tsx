import {useState,type ReactNode} from 'react';
import {Box,Button,Divider,MenuItem,Stack,TextField} from '@mui/material';
import {Cpu,Download,FileKey2,MonitorCog,ShieldCheck,Terminal} from 'lucide-react';
import {validOperator} from '../registry';
import {activationCommand,clientCommand,lanIP,requestCommand,requestLimit} from './profile';
import {CopyLine,Fingerprint,Help,Note,pair,row,Section,Tool} from './AccessParts';
import {mono} from './Window';
import type {QuickFlow} from './AccessDialog';
import type {Enrollment} from './useEnrollment';

const inputs={autoCapitalize:'none',spellCheck:false,autoComplete:'off'};
type Action='install'|'renew';

function Activation({flow,mode,user}:{flow:Enrollment;mode:Action;user:string}){
  const {access}=flow.selection!;
  const [login,setLogin]=useState(user);
  const [client,setClient]=useState('');
  const command=activationCommand(mode,access,login.trim(),client);
  return <Stack spacing={2}>
    <Section icon={FileKey2} title="已在本机签发">
      <Fingerprint flow={flow}/>
      <Stack {...row}>
        <Button size="small" variant="outlined" disabled={flow.busy} startIcon={<Download size={16}/>}
          onClick={()=>flow.download('profile')}>下载接入文件</Button>
        <Button size="small" disabled={flow.busy} onClick={flow.reset}>重新申请</Button>
      </Stack>
      <Help>将接入文件原名复制到 NUC 的工具目录。保留一份给其他电脑，另行告知根证书指纹。</Help>
    </Section>
    <Divider/>
    <Section icon={Terminal} title={mode==='install'?'在 NUC 安装 Agent':'在 NUC 更换证书'}>
      {mode==='install'?<>
        <Help>在解压并核验的 Agent 安装包目录中执行。首次安装只放行回环地址和下方这台调试电脑。</Help>
        <Box sx={pair}>
          <TextField size="small" label="NUC 普通用户名" value={login} onChange={e=>setLogin(e.target.value)}
            error={!!login&&!validOperator(login.trim())}
            slotProps={{inputLabel:{shrink:true},htmlInput:inputs}}/>
          <TextField size="small" label="调试电脑 IP" value={client} onChange={e=>setClient(e.target.value)}
            placeholder="例如 192.168.1.10" error={!!client&&(!lanIP(client)||lanIP(client)===access.profile.host)}
            slotProps={{inputLabel:{shrink:true},htmlInput:inputs}}/>
        </Box>
      </>:<Help>仅适用于默认 TLS 目录、端口和监听配置。重启会断开会话，请先结束调试。所有电脑都需导入新根并移除旧根。</Help>}
      {command?<CopyLine name={mode==='install'?'安装命令':'换证命令'} value={command} flow={flow}/>:
        <Help>填写允许登录的普通用户名和调试电脑的局域网 IP 后显示安装命令。</Help>}
    </Section>
  </Stack>;
}

export function SignPane({flow,host,user,installer,renew}:{
  flow:QuickFlow;host:string;user:string;installer?:ReactNode;renew:boolean;
}){
  const [mode,setMode]=useState<Action>(renew?'renew':'install');
  const [address,setAddress]=useState(lanIP(host)??'');
  const [request,setRequest]=useState('');
  const [unsafe,warn]=useState(false);
  const command=requestCommand(address);
  function edit(){
    flow.clear();
    setRequest('');
    warn(false);
  }
  if(flow.selection?.source==='issued')return <Activation flow={flow} mode={mode} user={user}/>;
  return <Stack spacing={2}>
    <Section icon={Cpu} title="在车载 NUC 生成请求">
      <Box sx={pair}>
        <TextField size="small" label="NUC 局域网 IP" value={address} placeholder="例如 192.168.1.20"
          slotProps={{inputLabel:{shrink:true},htmlInput:inputs}} disabled={flow.busy} onChange={e=>{edit();setAddress(e.target.value);}}
          error={!!address&&!command} helperText={address&&!command?'仅支持私网 IPv4、共享地址和 IPv6 ULA':undefined}/>
        <TextField size="small" select label="用途" value={mode} disabled={flow.busy}
          onChange={e=>{edit();setMode(e.target.value as Action);}}>
          <MenuItem value="install">首次安装</MenuItem>
          <MenuItem value="renew">换证或更换 IP</MenuItem>
        </TextField>
      </Box>
      <Help>{mode==='install'?'将工具放入 Agent 安装包的解压目录。':'将工具复制到 NUC，申请期间原服务照常运行。'}
        仅在 NUC 上执行，需 Python 3.9+、OpenSSL、systemd 和 bpftool。</Help>
      <Tool flow={flow} installer={mode==='install'?installer:undefined}/>
      {command?<CopyLine value={command} name="申请命令" flow={flow}/>:<Help>填写稳定的 NUC IP 后显示申请命令，默认端口 17904。</Help>}
    </Section>
    <Divider/>
    <Section icon={ShieldCheck} title="在本机签发证书">
      <Help>从可信终端复制完整请求，保留 BEGIN 和 END 两行。私钥留在 NUC，每次签发都会生成新根。</Help>
      <TextField multiline rows={2} size="small" label="证书请求（CSR）" value={request}
        placeholder="-----BEGIN CERTIFICATE REQUEST-----" disabled={!command||flow.busy}
        error={unsafe} helperText={unsafe?'只粘贴完整的公开请求，不要粘贴私钥。':undefined}
        sx={{'& textarea':{fontFamily:mono,fontSize:12}}} slotProps={{inputLabel:{shrink:true},htmlInput:{...inputs,maxLength:requestLimit+1}}}
        onChange={e=>{
          flow.clear();
          const text=e.target.value;
          const reject=/PRIVATE KEY/i.test(text)||text.length>requestLimit;
          warn(reject);
          setRequest(reject?'':text);
        }}/>
      {flow.actions(<Button size="small" variant="contained" disabled={flow.busy||!command||!request.trim()}
        onClick={()=>{flow.issue(address,request);setRequest('');}}>在本机签发</Button>)}
    </Section>
  </Stack>;
}

export function ClientPane({flow}:{flow:Enrollment}){
  const [action,setAction]=useState<'allow'|'revoke'>('allow');
  const [input,setInput]=useState('');
  const command=clientCommand(action,input);
  return <Stack spacing={2}>
    <Section icon={MonitorCog} title="管理调试电脑">
      <Help>由管理员在 NUC 执行，每次修改一个来源 IP。其他电脑、SSH 权限和系统防火墙保持不变。</Help>
      <Box sx={pair}>
        <TextField size="small" label="调试电脑 IP" value={input} placeholder="例如 192.168.1.10"
          slotProps={{inputLabel:{shrink:true},htmlInput:inputs}} error={!!input&&!command} helperText={input&&!command?'请填写单个局域网 IP，不能填写网段':undefined}
          onChange={e=>{flow.clear();setInput(e.target.value);}}/>
        <TextField size="small" select label="操作" value={action} onChange={e=>{flow.clear();setAction(e.target.value as typeof action);}}>
          <MenuItem value="allow">放行电脑</MenuItem>
          <MenuItem value="revoke">撤销放行</MenuItem>
        </TextField>
      </Box>
      {command&&<CopyLine name="访问命令" value={command} flow={flow}/>}
      <Note tone="warning">修改规则会重启 Agent 并断开所有调试会话。请先安全停机。</Note>
      <Tool flow={flow}/>
      <Help>仅支持工具管理的单 IP 规则。已有自定义防火墙或代理配置时，请按原有策略维护。</Help>
    </Section>
    <Divider/>
    <Section icon={FileKey2} title="从 NUC 取回接入文件">
      <Help>用此工具安装或换证后可导出公开文件。请另行告知使用者终端显示的指纹。</Help>
      <CopyLine name="导出命令" value="(set -C && sudo python3 -I arena-lan.py export > vehicle.arena-nuc.json)" flow={flow}/>
    </Section>
  </Stack>;
}
