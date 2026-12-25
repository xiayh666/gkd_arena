import { Box, Button, Tooltip, type ButtonProps } from "@mui/material";
import {
  Activity, Gamepad2, CircleAlert, CirclePause, CirclePlay, FileCheck, FileClock,
  LoaderCircle, Pause, Save, Wifi, WifiOff,
} from "lucide-react";
import { phase } from "./api";

type Panel = "remote" | "console" | "runtime" | "viewport";
interface Props {
  connected?: boolean;
  dirty: boolean;
  applied: boolean;
  working: boolean;
  scenePhase: string;
  physicsRunning: boolean;
  onNavigate: (panel: Panel) => void;
  onOpenScenes: () => void;
}

export default function SceneStatusBar({
  connected, dirty, applied, working, scenePhase, physicsRunning, onNavigate, onOpenScenes,
}: Props) {
  const connection = connected === undefined ? "连接状态未知" : connected ? "已连接" : "未连接";
  const document = working ? "处理中" : dirty ? "未保存" : applied ? "已加载" : "待加载";
  const DocumentIcon = working ? LoaderCircle : dirty ? Save : applied ? FileCheck : FileClock;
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
      <Tooltip title={`连接状态：${connection} · 查看控制台`} describeChild>
        <Button aria-label={`连接状态：${connection}`} color={connected ? "success" : connected === false ? "error" : "inherit"} onClick={() => onNavigate("console")}>
          {connected ? <Wifi size={17} /> : <WifiOff size={17} />}
        </Button>
      </Tooltip>
      <Tooltip title={`场景状态：${document} · 打开场景选择`} describeChild>
        <Button aria-label={`场景状态：${document}`} color={dirty || working ? "warning" : applied ? "success" : "inherit"} onClick={onOpenScenes}>
          <DocumentIcon size={17} />
        </Button>
      </Tooltip>
      <Box sx={{ flex: 1 }} />
      <Tooltip title="打开遥控器" describeChild>
        <Button aria-label="打开遥控器" color="inherit" onClick={() => onNavigate("remote")}>
          <Gamepad2 size={19} />
        </Button>
      </Tooltip>
      <Tooltip title={`运行状态：${phase[scenePhase] || scenePhase} · 查看运行面板`} describeChild>
        <Button aria-label={`运行状态：${phase[scenePhase] || scenePhase}`} color={runtimeColor} onClick={() => onNavigate("runtime")}>
          <RuntimeIcon size={17} />
        </Button>
      </Tooltip>
      <Tooltip title={`物理步进：${physicsRunning ? "运行中" : "未运行"} · 查看场景视图`} describeChild>
        <Button aria-label={`物理步进：${physicsRunning ? "运行中" : "未运行"}`} color={physicsRunning ? "success" : "inherit"} onClick={() => onNavigate("viewport")}>
          {physicsRunning ? <Activity size={17} /> : <Pause size={17} />}
        </Button>
      </Tooltip>
    </Box>
  );
}
