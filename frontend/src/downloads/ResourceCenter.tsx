import * as Effect from 'effect/Effect';
import {fromPromise, observe} from '../core/tasks';
import {useTaskSlot} from '../ui/useTaskSlot';
import {canDownload,useAccount} from "../accounts/account";
import {ResourceLibrary} from "../accounts/ResourceLibrary";
import {Tab,Tabs} from "@mui/material";
import {HardDrive,Library} from "lucide-react";
import {useSearchParams} from "react-router-dom";
import {DownloadCenter} from "./DownloadCenter";
import {useEffect, useState, type ReactNode} from "react";
import {Alert, Box, Button, Chip, IconButton, InputAdornment, LinearProgress,
  Paper, Stack, TextField, Tooltip, Typography} from "@mui/material";
import {Bot, Check, Cpu, Download, FlaskConical, Map, PackageOpen, RefreshCw, Search} from "lucide-react";

const endpoint = "/api/v1/resources";
const states = {
  installed: "已安装", missing: "未安装", queued: "等待下载",
  downloading: "下载中", failed: "下载失败", incomplete: "缺少依赖"
};
type Pack = {
  id:string; name:string; category:string; version:string; requires:string[];
  total:number; done:number; state:keyof typeof states; error?:string;
};
type Catalog = {required?:string[]; configured:boolean; packages:Pack[]};
const size = (n:number) => n >= 1024**3 ? (n/1024**3).toFixed(2)+" GB" :
  n >= 1024**2 ? (n/1024**2).toFixed(1)+" MB" : Math.ceil(n/1024)+" KB";
const busy = (p:Pack) => p.state==="queued" || p.state==="downloading";
const needed = (p:Pack) => p.state!=="installed" && !busy(p);

export default function ResourceCenter({navigation}:{navigation:ReactNode}) {
  const [params,setParams] = useSearchParams();
  const account=useAccount();
  if(account){
    const download=canDownload(account.user);
    const library=!download || params.get('tab')==='library' ||
      (account.user.access==='download' && !params.has('tab'));
    const switcher=download?<Tabs aria-label="资源位置" value={library?'library':'local'} onChange={(_,value)=>setParams({tab:value})}
      sx={{borderBottom:1,borderColor:'divider',minHeight:44,
        '& .MuiTab-root':{minHeight:44,px:{xs:1.25,sm:2.5},borderRadius:'8px 8px 0 0',fontWeight:600},'& .Mui-selected':{bgcolor:'#f3eefb'}}}>
      <Tab value="local" label="本机资源" iconPosition="start" icon={<HardDrive size={18}/>}/>
      <Tab value="library" label="资源库" iconPosition="start" icon={<Library size={18}/>}/>
    </Tabs>:null;
    return library?<ResourceLibrary navigation={navigation} switcher={switcher}/>:
      <DownloadCenter navigation={navigation} switcher={switcher}/>;
  }
  const local = ['localhost' ,'127.0.0.1','[::1]'].includes(window.location.hostname);
  if (local && params.get('target')==='server') {
    return <ServerResources navigation={navigation} back={()=>setParams({})}/>;
  }
  return <DownloadCenter navigation={navigation}
    openServer={local ? ()=>setParams({target:'server'}) : undefined}/>;
}

function ServerResources({navigation,back}:{navigation:ReactNode;back:()=>void}) {
  const [catalog,setCatalog]=useState<Catalog>();
  const [error,setError]=useState("");
  const [filter,setFilter]=useState("全部");
  const [query,setQuery]=useState("");
  const [refresh,setRefresh]=useState(0);
  const [posting,setPosting]=useState(false);
  const installation = useTaskSlot();
  useEffect(() => {
    const status = Effect.gen(function*() {
      while (true) {
        const data = yield* fromPromise(async signal => {
          const response = await fetch(endpoint, {signal});
          if (!response.ok) throw Error('资源服务不可用');
          const catalog: Catalog = await response.json();
          if (!Array.isArray(catalog.packages)) throw Error('资源清单格式无效');
          return catalog;
        });
        setCatalog(data);
        setError('');
        if (!data.packages.some(busy)) return;
        yield* Effect.sleep(900);
      }
    });
    return observe(status, {
      success: () => {},
      failure: () => setError('无法连接仿真主机的资源服务，请检查 resources 服务后刷新。'),
    });
  }, [refresh]);

  async function install(ids: string[]) {
    if (installation.busy) return;
    setPosting(true);
    await installation.start(fromPromise(async signal => {
      const res = await fetch(endpoint, {
        method:'POST', headers:{'Content-Type':'application/json', 'X-Arena-Action':'install'},
        body:JSON.stringify(ids), signal,
      });
      if (!res.ok) throw Error((await res.json()).error);
    }), {
      success: () => setRefresh(n => n + 1),
      failure: error => setError(error.message),
      settled: () => setPosting(false),
    });
  }
  const packs=catalog?.packages??[];
  const pending=packs.filter(needed);
  const required=packs.filter(p=>catalog?.required?.includes(p.id)&&p.state!=="installed");
  const active=packs.filter(busy);
  const installed=packs.filter(p=>p.state==="installed").length;
  const remaining=pending.reduce((n,p)=>n+p.total-p.done,0);
  const visible=packs.filter(p=>(filter==="全部" || filter===p.category ||
    (filter==="未安装" && p.state!=="installed") || (filter==="已安装" && p.state==="installed")) &&
    (p.name+" "+p.version).toLowerCase().includes(query.trim().toLowerCase()));
  const disabled=posting || !catalog?.configured;
  return <Box sx={{display:"flex",height:"100dvh",bgcolor:"#fffbfe"}}>
    {navigation}
    <Box component="main" sx={{flex:1,minWidth:0,overflowY:"auto"}}>
      <Stack direction="row" spacing={1.5} sx={{alignItems:"center",px:3,height:64}}>
        <PackageOpen/><Typography variant="h6" sx={{flex:1}}>仿真服务资源</Typography>
        <Button onClick={back}>返回本机下载中心</Button>
        <Tooltip title="刷新安装状态"><IconButton aria-label="刷新安装状态" onClick={()=>setRefresh(n=>n+1)}><RefreshCw size={20}/></IconButton></Tooltip>
      </Stack>
      <Stack spacing={3} sx={{maxWidth:1080,mx:"auto",p:{xs:2,md:4}}}>
        {error&&<Alert severity="error">{error}</Alert>}
        {catalog&&!catalog.configured&&<Alert severity="info">仿真主机已安装的资源可离线使用。下载前请在部署环境中设置 ARENA_RESOURCE_URL。</Alert>}
        {!catalog&&!error&&<><Typography>正在校验本地资源…</Typography><LinearProgress/></>}
        {catalog&&<>
          {required.length>0&&<Alert severity="info" action={<Button disabled={disabled||!required.some(needed)} onClick={()=>install(required.filter(needed).map(p=>p.id))}>一键补齐</Button>}>
            仿真启动依赖 · {required.map(p=>p.name+" "+p.version).join("、")}。下载完成后服务自动启动。
          </Alert>}
          <Paper elevation={0} sx={{p:3,borderRadius:5,bgcolor:"#eee7fa"}}>
            <Stack direction={{xs:"column",sm:"row"}} sx={{alignItems:{sm:"center"}}} spacing={2}>
              <Box sx={{flex:1}}>
                <Typography variant="h5">已安装 {installed} / {packs.length} 个资源包</Typography>
                <Typography sx={{mt:1}} color="text.secondary">{active.length ? active.length+" 个任务进行中" : pending.length ? "还需下载 "+size(remaining) : "全部资源已就绪"} · 保存在仿真主机</Typography>
              </Box>
              <Button sx={{borderRadius:8,px:3,py:1.2}} variant="contained" disableElevation startIcon={<Download size={18}/>}
                disabled={disabled||!pending.length} onClick={()=>install(pending.map(p=>p.id))}>下载全部缺失资源</Button>
            </Stack>
            {active.length>0&&<LinearProgress sx={{mt:2,height:6,borderRadius:3}} variant="determinate"
              value={100*active.reduce((n,p)=>n+p.done,0)/active.reduce((n,p)=>n+p.total,0)}/>}
          </Paper>
          <Stack direction="row" sx={{alignItems:"center",gap:1,flexWrap:"wrap"}}>
            {["全部",...new Set(packs.map(p=>p.category)),"未安装","已安装"].map(name=>
              <Chip key={name} label={name} aria-pressed={filter===name} onClick={()=>setFilter(name)}
                variant={filter===name?"filled":"outlined"} color={filter===name?"primary":"default"}/>)}
            <TextField size="small" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索名称或版本"
              sx={{ml:"auto",width:220,"& .MuiOutlinedInput-root":{borderRadius:6}}}
              slotProps={{htmlInput:{"aria-label":"搜索资源包"},input:{startAdornment:<InputAdornment position="start"><Search size={18}/></InputAdornment>}}}/>
          </Stack>
          <Stack spacing={1.5}>
            {visible.map(p=>{
              const Icon=p.category==="机器人"?Bot:p.category==="设备"?Cpu:p.category==="场地"?Map:FlaskConical;
              const deps=p.requires.map(id=>packs.find(r=>r.id===id)?.name).join("、");
              return <Paper key={p.id} component="article" elevation={0} sx={{bgcolor:"#f7f2fa",borderRadius:4,p:2.5}}>
                <Stack direction="row" spacing={2} sx={{alignItems:"center",flexWrap:"wrap"}} useFlexGap>
                  <Box sx={{bgcolor:"#e8def8",color:"#4f378b",borderRadius:4,p:1.5,display:"flex"}}><Icon/></Box>
                  <Box sx={{flex:1,minWidth:150}}>
                    <Typography variant="h6" sx={{fontSize:17}}>{p.name} · v{p.version}</Typography>
                    <Typography variant="body2" color="text.secondary">{p.category} · {size(p.total)}{deps&&" · 依赖 "+deps}</Typography>
                  </Box>
                  {p.state==="installed"?<Chip icon={<Check size={16}/>} label="已安装" color="success" variant="outlined"/>:
                    busy(p)?<Typography>{states[p.state]} · {Math.floor(p.done*100/p.total)}%</Typography>:
                    <Button variant="outlined" sx={{borderRadius:6}} disabled={disabled} startIcon={<Download size={17}/>}
                      onClick={()=>install([p.id])}>{p.state==="failed"?"重试":p.state==="incomplete"?"补齐依赖":p.done?"继续下载":"下载"}</Button>}
                </Stack>
                {busy(p)&&<LinearProgress sx={{mt:2}} variant="determinate" value={p.done*100/p.total}/>}
                {p.error&&<Alert sx={{mt:1}} severity="error">{p.error}</Alert>}
              </Paper>;
            })}
            {!visible.length&&<Typography sx={{textAlign:"center",py:6}}>没有匹配的资源包</Typography>}
          </Stack>
        </>}
      </Stack>
    </Box>
  </Box>;
}
