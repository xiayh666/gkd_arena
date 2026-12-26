import { Box, Button, Tooltip, Typography, type ButtonProps } from "@mui/material";
import {
  Activity, CircleAlert, CirclePause, CirclePlay, FileCheck, FileClock,
  LoaderCircle, Monitor, Pause, Save, Wifi, WifiOff,
} from "lucide-react";
import { phase } from "../api";
import {useEffect,useState,type ReactNode} from "react";
import type {LiveView} from "../simulation/runtime";

function SimulationTime({run}:{run:LiveView}){
  const [label,setLabel]=useState('');
  useEffect(()=>{
    let previous=0, wall=performance.now(), first=true, paused=false;
    return run.subscribe(frame=>{
      const time=performance.now(), elapsed=time-wall;
      if(!first&&paused===frame.paused&&elapsed<500)return;
      const speed=first||paused||elapsed<100?'':((frame.ms-previous)/elapsed).toFixed(2)+'×';
      paused=frame.paused;
      setLabel((frame.ms/1000).toFixed(1)+' s'+(paused?' · 已暂停':speed?' · '+speed:''));
      previous=frame.ms;wall=time;first=false;
    });
  },[run]);
  return <Tooltip title="仿真时间与实际运行倍率"><Typography variant="caption" noWrap
    sx={{fontVariantNumeric:'tabular-nums',mx:.5}}>{label}</Typography></Tooltip>;
}

type Panel = "console" | "viewport";
interface Props {
  connected?: boolean;
  local?: boolean;
  browser?: boolean;
  simulation?: LiveView;
  dirty: boolean;
  applied: boolean;
  working: boolean;
  scenePhase: string;
  physicsRunning: boolean;
  robotStatus: ReactNode;
  onNavigate: (panel: Panel) => void;
  onOpenScenes: () => void;
}

export default function SceneStatusBar({
  connected, local, browser, simulation, dirty, applied, working, scenePhase, physicsRunning, robotStatus, onNavigate, onOpenScenes,
}: Props) {
  const connection = connected === undefined ? "连接状态未知" : connected ? "已连接" : "未连接";
  const document = working ? "处理中" : dirty ? "未保存" : browser ? "已保存" : applied ? "已加载" : "待加载";
  const DocumentIcon = working ? LoaderCircle : dirty ? Save : applied || browser ? FileCheck : FileClock;
  const pending = scenePhase === "starting" || scenePhase === "stopping";
  const running = scenePhase === "running" || scenePhase === "software_running";
  const RuntimeIcon = scenePhase === "failed" ? CircleAlert : pending ? LoaderCircle : running ? CirclePlay : CirclePause;
  const runtimeColor: ButtonProps["color"] = scenePhase === "failed" ? "error" : pending ? "warning" : running ? "success" : "inherit";

  return (
    <Box component="footer" aria-label="场景状态栏" sx={{
      display: "flex", alignItems: "center", gap: 0.5, px: 1,
      height: 36, flexShrink: 0, borderTop: 1, borderColor: "divider",
      bgcolor: "background.paper", color: "text.secondary",
      "& .MuiButton-root": { minWidth: 32, width: 32, height: 28, p: 0, borderRadius: 1 },
    }}>
      {local?<Tooltip title="离线项目 · 查看控制台"><Button aria-label="离线项目" onClick={()=>onNavigate("console")}>
        <Monitor size={17}/></Button></Tooltip>:<Tooltip title={`连接状态：${connection} · 查看控制台`} describeChild>
        <Button aria-label={`连接状态：${connection}`} color={connected ? "success" : connected === false ? "error" : "inherit"} onClick={() => onNavigate("console")}>
          {connected ? <Wifi size={17} /> : <WifiOff size={17} />}
        </Button>
      </Tooltip>}
      <Tooltip title={`场景状态：${document} · 打开场景选择`} describeChild>
        <Button aria-label={`场景状态：${document}`} color={dirty || working ? "warning" : applied ? "success" : "inherit"} onClick={onOpenScenes}>
          <DocumentIcon size={17} />
        </Button>
      </Tooltip>
      <Box sx={{ flex: 1 }} />
      {simulation&&<SimulationTime run={simulation}/>}
      {robotStatus}
      <Tooltip title={`运行状态：${phase[scenePhase] || scenePhase} · 查看控制台`} describeChild>
        <Button aria-label={`运行状态：${phase[scenePhase] || scenePhase}`} color={runtimeColor} onClick={() => onNavigate("console")}>
          <RuntimeIcon size={17} />
        </Button>
      </Tooltip>
      <Tooltip title={`物理步进：${scenePhase === 'unknown' ? '未知' : physicsRunning ? "运行中" : "未运行"} · 查看场景视图`} describeChild>
        <Button aria-label={`物理步进：${scenePhase === 'unknown' ? '未知' : physicsRunning ? "运行中" : "未运行"}`} color={physicsRunning ? "success" : "inherit"} onClick={() => onNavigate("viewport")}>
          {physicsRunning ? <Activity size={17} /> : <Pause size={17} />}
        </Button>
      </Tooltip>
    </Box>
  );
}
