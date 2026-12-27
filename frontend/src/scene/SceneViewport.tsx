import {Move, Orbit, Magnet, Crosshair, Maximize2, Layers2, House, Video, type LucideIcon} from 'lucide-react';
import {useServices} from '../ui/Application';
import {DownloadGate} from '../downloads/DownloadGate';
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  IconButton,
  Tooltip,
  Divider,
  Stack,

  useTheme,
} from "@mui/material";
import {useNotifications} from "../ui/notifications";
import { SceneView, type Pose } from "./scene-view";
import type { SceneInstance, SceneObject, VisualModel, SceneWorld } from "../api";
import {PlanView} from '../simulation/PlanView';
import type {LiveView} from '../simulation/runtime';
import type {FaultPart} from './part-faults';

interface Props {
  faultParts?: readonly FaultPart[];
  simulation?:LiveView;
  realtime?:boolean;
  instances: SceneInstance[];
  objects?:SceneObject[];
  world?:SceneWorld|null;
  models?: Record<string,VisualModel>;
  selected: string | null;
  focusRequest?:number;
  partNames?:string[];
  onObjectMenu?:(id:string|null,x:number,y:number,mesh?:string)=>void;
  disabled: boolean;
  onReady?:()=>void;
  onDefer?:()=>void;
  onLoadError?:(message:string)=>void;
  onSelect: (id: string | null, motor?:string) => void;
  onChange: (id: string, pose: Pose) => void;
}
export default function SceneViewport(props: Props) {
  const urls = [props.world?.mesh_url, ...props.instances.map(r => props.models?.[r.template]?.url)];
  return <DownloadGate urls={urls} subject="场景预览" onDefer={props.onDefer}>
    <LocalScene {...props}/>
  </DownloadGate>;
}
function LocalScene(props: Props) {
  const app = useServices();
  const theme = useTheme();
  const notify=useNotifications();
  const host = useRef<HTMLDivElement>(null),
    view = useRef<SceneView | null>(null),
    current = useRef(props),
    fitted = useRef(false);
  current.current = props;
  const failed = useCallback((message: string) => {
    const report = current.current.onLoadError;
    if (report) report(message);
    else notify(message, "error");
  }, [notify]);
  const worldFailed = useCallback(() => failed("场地加载失败，请检查世界资源"), [failed]);
  const [mode, setMode] = useState<"translate" | "rotate">("translate"),
    [snap, setSnap] = useState(false),
    [error, setError] = useState("");
  const [follow,setFollow]=useState(false);
  const canFollow = !!props.simulation && props.instances.some(r=>r.id===props.selected);
  useEffect(() => {
    if (!host.current) return;
    let scene: SceneView;
    try {
      scene = new SceneView(
        host.current,
        (...args) => current.current.onSelect(...args),
        (id, pose) => current.current.onChange(id, pose),
        {
          background: theme.palette.background.default,
          primary: theme.palette.primary.main,
          text: theme.palette.text.primary,
          realtime:props.realtime,
          modelError:()=>failed("机器人 PROTO 预览加载失败"),
          ready:()=>current.current.onReady?.(),
          onObjectMenu:(...args)=>current.current.onObjectMenu?.(...args),
        },
        app.consume,
      );
      view.current = scene;
      scene.sync(
        current.current.instances,
        current.current.selected,
        current.current.disabled,
        current.current.models,
        current.current.objects,
        current.current.partNames,
      );
      scene.setWorld(current.current.world,worldFailed);
      scene.focus(true);
      setError("");
    } catch (error) {
      if(!/WebGL|GL context/i.test(String(error)))throw error;
      setError("WebGL");
      return;
    }
    return () => {
      scene.dispose();
      view.current = null;
    };
  }, [app, props.realtime, failed, worldFailed]);
  useEffect(() => {
    view.current?.setPartFaults(props.faultParts ?? []);
  }, [app, props.realtime, failed, worldFailed, props.faultParts]);
  // A WebGL failure is recoverable once the 2D fallback is mounted.
  useEffect(() => {
    if (error) current.current.onReady?.();
  }, [error]);
  useEffect(()=>{
    if (!props.simulation) return;
    if(current.current.instances.length===1 && current.current.selected)setFollow(true);
    const remove=props.simulation.subscribe(frame=>view.current?.displayFrame(frame));
    return ()=>{
      remove();
      view.current?.displayFrame();
      setFollow(false);
    };
  },[props.simulation]);
  useEffect(() => {
    view.current?.sync(props.instances, props.selected, props.disabled, props.models,props.objects,props.partNames);
    if ((props.instances.length||(props.objects?.length||0)) && !fitted.current && view.current) {
      view.current.focus(true);
      fitted.current = true;
    }
  }, [props.instances, props.selected, props.disabled, props.models,props.objects,props.partNames,props.simulation]);
  useEffect(()=>{
    if(props.simulation)view.current?.follow(canFollow&&follow?props.selected!:undefined);
  },[follow,canFollow,props.selected,props.simulation]);
  useEffect(() => {view.current?.setWorld(props.world,worldFailed);},[props.world, worldFailed]);
  useEffect(()=>{if(props.focusRequest)view.current?.focus();},[props.focusRequest]);
  useEffect(() => {
    view.current?.mode(mode, snap);
  }, [mode, snap]);
  return (
    <Box
      sx={{ height: "100%", display: "flex", flexDirection: "column" }}
      onKeyDown={(e) => {
        if (
          (e.target as HTMLElement).matches("input,textarea") ||
          e.ctrlKey ||
          e.metaKey
        )
          return;
        const key = e.key.toLowerCase();
        if (["w", "e", "f", "1", "0", "escape"].includes(key))
          e.preventDefault();
        if (key === "w") setMode("translate");
        if (key === "e") setMode("rotate");
        if (key === "f") view.current?.focus();
        if (key === "1") view.current?.top();
        if (key === "0") view.current?.reset();
        if (key === "escape") view.current?.cancelDrag();
      }}
    >
      {(!error || props.simulation) && <Stack direction="row" role="toolbar" aria-label="场景工具"
        sx={{alignItems:'center',gap:.375,px:1,py:.5,bgcolor:'background.paper',borderBottom:1,borderColor:'divider',overflowX:'auto'}}>
        {props.simulation ? <Tool label="跟随" icon={Video} disabled={!canFollow} active={canFollow&&follow} run={()=>setFollow(!follow)}/> :
          <>
            <Tool label="移动工具" hint="W" icon={Move} active={mode==='translate'} run={()=>setMode('translate')}/>
            <Tool label="旋转工具" hint="E" icon={Orbit} active={mode==='rotate'} run={()=>setMode('rotate')}/>
            <Tool label="吸附" icon={Magnet} active={snap} run={()=>setSnap(!snap)}/>
          </>}
        {!error && <>
          <Divider orientation="vertical" flexItem sx={{mx:.5,my:.5}}/>
          <Tool label="聚焦" hint="F" icon={Crosshair} disabled={!props.selected} run={()=>view.current?.focus()}/>
          <Tool label="显示全部对象" icon={Maximize2} caption="显示全部" run={()=>{setFollow(false);view.current?.focus(true);}}/>
          <Tool label="顶视图" hint="1" icon={Layers2} caption="顶视图" run={()=>view.current?.top()}/>
          <Tool label="重置视角" hint="0" icon={House} run={()=>{setFollow(false);view.current?.reset();}}/>
        </>}
      </Stack>}
      <Box
        ref={host}
        tabIndex={0}
        aria-label="三维场景视口"
        sx={{
          flex: 1,
          minHeight: 120,
          position: "relative",
          outline: "none",
          "&:focus-visible": {
            outline: "2px solid",
            outlineColor: "primary.main",
            outlineOffset: -2,
          },
        }}
        onPointerDown={() => host.current?.focus()}
      >
        {error && <PlanView simulation={props.simulation} instances={props.instances}
          objects={props.objects??[]} field={!!props.world} selected={props.selected}
          follow={canFollow&&follow} onSelect={props.onSelect}/>}

      </Box>
    </Box>
  );
}

function Tool({label,hint,icon:Icon,caption,active,disabled,run}:{
  label:string; caption?:string; hint?:string; icon:LucideIcon; active?:boolean; disabled?:boolean; run:()=>void;
}) {
  return <Tooltip title={hint ? label+' · '+hint : label} describeChild>
    <span><IconButton aria-label={label} aria-pressed={active} disabled={disabled} onClick={run}
      sx={{height:32,minWidth:32,width:caption?'auto':32,px:caption?1:0,gap:.5,fontSize:12,whiteSpace:'nowrap',borderRadius:2,color:active?'primary.main':'text.secondary',
        bgcolor:active?'action.selected':undefined,'&.Mui-focusVisible':{outline:'2px solid',outlineColor:'primary.main'}}}>
      <Icon size={17} strokeWidth={1.8}/>{caption}
    </IconButton></span>
  </Tooltip>;
}
