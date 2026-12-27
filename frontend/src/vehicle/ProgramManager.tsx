import {useMemo,useState} from 'react';
import {
  Alert, Button, Dialog, DialogContent, Divider, Stack, TextField, Typography,
} from '@mui/material';
import {Check, Copy, Download, Package, Terminal, Undo2, Upload} from 'lucide-react';
import MaintenanceProgress from './MaintenanceProgress';
import {inset,WindowFooter,WindowHeading,windowPaper} from './enrollment/Window';
import PropertySection from '../ui/PropertySection';
import {PropertyRow, PropertyRows} from '../ui/PropertyRows';
import {preparationCommand, type InstalledProgram, type ProgramRelease} from './programProtocol';
import {acceptsChange, supported, type ProgramChange} from './programTransfer';
import {useProgramManager} from './useProgramManager';
import type {Nuc} from './registry';

const mib = (size:number) => (size/1048576).toFixed(2)+' MiB';
const title = (item:ProgramRelease) => item.id+' · '+item.version;
const actions = {install:'安装',activate:'设为当前',rollback:'回滚'};
const steps = {
  checking:'核对 NUC 版本',local:'读取本地清单',catalog:'读取服务器目录',download:'读取并校验程序包',
  upload:'传至 NUC',commit:'等待设备确认',verify:'复核已装版本',
};

type Props = {scope:string; device:Nuc};

function Preparation({item,device,close}:{item:InstalledProgram;device:Nuc;close:()=>void}) {
  const [account,setAccount] = useState('');
  const [copied,setCopied] = useState<{text:string;ok:boolean}>();
  const command = preparationCommand(item,account,device.user);
  const copy = () => {
    if (!command) return;
    void navigator.clipboard.writeText(command).then(() => setCopied({text:command,ok:true}),
      () => setCopied({text:command,ok:false}));
  };
  return <Dialog open onClose={close} maxWidth={false} slotProps={{paper:{sx:{...windowPaper,width:536}}}}>
    <WindowHeading icon={Terminal} onClose={close}>现场准备</WindowHeading>
    <DialogContent dividers sx={{px:inset,py:2.5,overflowWrap:'anywhere','--inspector-label':'88px','& .MuiTypography-body2':{fontSize:13,lineHeight:1.65,py:.5}}}>
      <Stack spacing={2}>
        <PropertyRows>
          <PropertyRow label="目标设备"><Typography variant="body2">{device.name} · {device.host}:{device.port}</Typography></PropertyRow>
          <PropertyRow label="当前版本"><Typography variant="body2">{title(item)}</Typography></PropertyRow>
        </PropertyRows>
        <TextField autoFocus label="现场运行账号" size="small" value={account} autoComplete="off"
          onChange={event => {setAccount(event.target.value);setCopied(undefined);}}
          error={!!account && !command} helperText="使用独立的普通账号，不能使用 root 或网页 SSH 账号。"/>
        {command && <Typography component="code" variant="body2" sx={{p:1.5,bgcolor:'#f3eef9',
          borderRadius:'8px',userSelect:'all'}}>{command}</Typography>}
        <Typography variant="body2" sx={{color:'text.secondary'}}>
          请管理员在 NUC 现场终端执行。命令会复核版本，解包到新目录并显示路径，不会启动程序。
        </Typography>
        {copied && copied.text === command &&
          <Typography role="status" variant="caption">{copied.ok?'命令已复制':'请手动复制上方命令。'}</Typography>}
      </Stack>
    </DialogContent>
    {navigator.clipboard&&<WindowFooter>
      <Button variant="contained" disabled={!command} onClick={copy} startIcon={<Copy size={15}/>}>复制命令</Button>
    </WindowFooter>}
  </Dialog>;
}

export default function ProgramManager({scope,device}:Props) {
  return <Panel key={JSON.stringify([scope,device.id,device.revision])} scope={scope} device={device}/>;
}

function Panel({scope,device}:Props) {
  const manager = useProgramManager(scope,device);
  const {inventory,offers,local,progress} = manager;
  const [pending,setPending] = useState<ProgramChange>();
  const [preparing,setPreparing] = useState<InstalledProgram>();
  const close = () => setPending(undefined);
  const busy = !manager.ready || !!progress;
  const valid = (change:ProgramChange) => !!inventory && !busy && acceptsChange(inventory,change);
  const installable = inventory && offers?.filter(item => acceptsChange(inventory,{action:'install',item}));
  const localIssue = local && inventory && (!supported(local,inventory.arch) ? '程序包架构与设备不符。'
    : local.signer !== inventory.signer ? '设备不信任此程序包的签名。'
    : !acceptsChange(inventory,{action:'install',item:local}) ? '该版本已安装。' : undefined);
  const groups = useMemo(() => {
    const programs = new Map<string,InstalledProgram[]>();
    for (const item of inventory?.items ?? []) {
      const versions = programs.get(item.id) ?? [];
      if (item.active) versions.unshift(item);
      else versions.push(item);
      programs.set(item.id,versions);
    }
    return Array.from(programs);
  },[inventory]);
  const current = inventory?.items.find(item => item.active && item.id === pending?.item.id);
  const confirm = () => {
    if (pending && valid(pending)) manager.apply(pending);
    close();
  };

  return <PropertySection title="车载程序" icon={<Package size={16}/>} action={
    <Button size="small" disabled={busy} onClick={manager.check}>读取已装程序</Button>}>
    {progress&&<MaintenanceProgress title={steps[progress.step]}
      fraction={'fraction' in progress?progress.fraction:undefined}
      cancel={progress.step!=='commit'&&progress.step!=='verify'?manager.cancel:undefined}/>}
    {manager.error && <Alert severity="error" sx={{py:0,overflowWrap:'anywhere'}}>{manager.error}</Alert>}
    {manager.notice && <Alert severity="success" sx={{py:0}}>{manager.notice}</Alert>}
    {inventory && <Stack spacing={.75}>
      <Stack direction="row" sx={{alignItems:'baseline',gap:1,flexWrap:'wrap'}}>
        <Typography variant="body2" sx={{fontWeight:600,mr:'auto',overflowWrap:'anywhere'}}>{device.name}</Typography>
        <Typography variant="caption" sx={{color:'text.secondary'}}>
          {inventory.arch} · {inventory.items.length ? inventory.items.length+' 个版本' : '尚未安装车载程序'}
        </Typography>
      </Stack>
      {!!inventory.items.length && <Typography variant="caption" sx={{color:'text.secondary'}}>
        切换版本只影响下次现场准备，运行中的程序保持不变。
      </Typography>}
      {groups.map(([id,versions])=><Stack key={id} role="group" aria-label={id} sx={{overflowWrap:'anywhere'}}>
        <Typography sx={{fontSize:13,fontWeight:600,pt:.75,pb:.5}}>{id}</Typography>
        {versions.map(item=>{
          const change:ProgramChange = {action:item.previous?'rollback':'activate',item};
          return <Stack key={item.version} direction="row" sx={{alignItems:'center',gap:1,py:.25,flexWrap:'wrap'}}>
            <Typography sx={{flex:'1 1 64px',fontSize:13,fontVariantNumeric:'tabular-nums'}}>{item.version}</Typography>
            {item.active ? <>
              <Typography variant="caption" sx={{color:'success.dark',display:'flex',gap:.5,alignItems:'center'}}>
                <Check size={15}/>当前
              </Typography>
              <Button size="small" disabled={busy} onClick={() => setPreparing(item)}>现场准备</Button>
            </> : <Button size="small" disabled={!valid(change)}
              startIcon={item.previous?<Undo2 size={14}/>:undefined} onClick={() => setPending(change)}>
              {actions[change.action]}
            </Button>}
          </Stack>;
        })}
      </Stack>)}
    </Stack>}
    {inventory&&<Divider/>}
    <Stack direction="row" sx={{alignItems:'center',gap:1,flexWrap:'wrap'}}>
      <Button component="label" size="small" variant="outlined" startIcon={<Upload size={15}/>} disabled={busy}>
        选择签名包
        <input hidden aria-label="本地签名清单和程序包" type="file" multiple disabled={busy} accept=".json,.tar.gz,.gz"
          onChange={event => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            if (files.length) manager.choose(files);
          }}/>
      </Button>
      {manager.owner && <Button size="small" startIcon={<Download size={15}/>} disabled={busy}
        onClick={manager.catalog}>读取服务器目录</Button>}
    </Stack>
    <Typography variant="caption" sx={{color:'text.secondary'}}>
      同时选择 .json 和 .tar.gz，确认安装后传至 NUC。
    </Typography>
    {local && <Stack spacing={.5}>
      <Typography variant="body2" sx={{overflowWrap:'anywhere'}}>本地 · {title(local)} · {local.arch} · {mib(local.size)}</Typography>
      {localIssue ? <Typography variant="caption" sx={{color:'#924800'}}>{localIssue}</Typography> :
        <Button size="small" disabled={!valid({action:'install',item:local})} sx={{alignSelf:'end'}}
          onClick={() => setPending({action:'install',item:local})}>安装本地包</Button>}
    </Stack>}
    {!inventory && !progress && (local || offers) &&
      <Typography variant="caption" sx={{color:'text.secondary'}}>请先读取已装程序，核对设备及可安装版本。</Typography>}
    {installable && <Stack spacing={.75}>
      <Typography variant="caption" sx={{color:'text.secondary'}}>{installable.length?'服务器可用版本':
        !offers?.length?'服务器尚未发布车载程序。':'已过滤装过的版本，以及架构或签名来源不匹配的包。'}</Typography>
      <Stack spacing={.5} sx={{maxHeight:240,overflowY:'auto'}}>
      {installable.map(item => <Stack key={title(item)+item.arch} direction="row" sx={{alignItems:'center',gap:1,flexWrap:'wrap'}}>
        <Typography variant="body2" sx={{mr:'auto',overflowWrap:'anywhere'}}>{title(item)} · {item.arch} · {mib(item.size)}</Typography>
        <Button size="small" disabled={busy} onClick={() => setPending({action:'install',item})}>安装</Button>
      </Stack>)}
      </Stack>
    </Stack>}
    {preparing && inventory?.items.includes(preparing) &&
      <Preparation item={preparing} device={device} close={() => setPreparing(undefined)}/>}
    <Dialog open={!!pending} onClose={close} maxWidth={false} slotProps={{paper:{sx:{...windowPaper,width:536}}}}>
      <WindowHeading icon={pending?.action==='rollback'?Undo2:Package} onClose={close}>{pending && (pending.action === 'activate' ? '设为当前版本' : actions[pending.action]+'车载程序')}</WindowHeading>
      <DialogContent dividers sx={{px:inset,py:2.5,overflowWrap:'anywhere','--inspector-label':'88px','& .MuiTypography-body2':{fontSize:13,lineHeight:1.65,py:.5}}}>
        {pending && <Stack spacing={2}>
          <PropertyRows>
            <PropertyRow label="目标设备"><Typography variant="body2">{device.name} · {device.host}:{device.port}</Typography></PropertyRow>
            <PropertyRow label="程序"><Typography variant="body2">{pending.item.id}</Typography></PropertyRow>
            <PropertyRow label="当前版本"><Typography variant="body2">{current?.version || '未指定'}</Typography></PropertyRow>
            <PropertyRow label="目标版本"><Typography variant="subtitle2">{pending.item.version} · {pending.item.arch}</Typography></PropertyRow>
            {pending.action === 'install' && <PropertyRow label="程序来源"><Typography variant="body2">
              {pending.item === local?'本地签名包':'服务器目录'} · {mib(pending.item.size)}
            </Typography></PropertyRow>}
            <PropertyRow label="签发者指纹"><Typography variant="body2" component="code" sx={{display:'block',userSelect:'all'}}>
              {pending.item.signer}
            </Typography></PropertyRow>
          </PropertyRows>
          <Typography variant="body2" sx={{color:'text.secondary'}}>
            {pending.action === 'install' ? '安装后保留当前版本。' : '将更改下次现场准备使用的版本。'}此操作不会启动或重启程序。
          </Typography>
        </Stack>}
      </DialogContent>
      <WindowFooter>
        <Button onClick={close}>取消</Button>
        <Button variant="contained" disabled={!pending || !valid(pending)} onClick={confirm}>确认{pending && actions[pending.action]}</Button>
      </WindowFooter>
    </Dialog>
  </PropertySection>;
}
