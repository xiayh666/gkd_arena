import {createLucideIcon, Move, Rotate3d, Scale3d, Magnet, Crosshair, House, type LucideIcon} from 'lucide-react';
import {useServices} from '../ui/Application';
import {DownloadGate} from '../downloads/DownloadGate';
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  IconButton,
  Tooltip,
  Stack,
  useTheme,
} from "@mui/material";
import {useNotifications} from "../ui/notifications";
import { SceneView, type Pose, type TransformMode } from "./scene-view";
import type { SceneInstance, SceneObject, VisualModel, SceneWorld } from "../api";
import {PlanView} from '../simulation/PlanView';
import type {LiveView} from '../simulation/runtime';
import type {FaultPart} from './part-faults';

// Frame two objects together. The top view keeps the current target and
// looks straight down at the ground plane, independent of object bounds.
const FrameAll = createLucideIcon('FrameAll', [
  ['path', {d:'M3 8V4h5m8 0h5v4M3 16v4h5m8 0h5v-4', key:'corners'}],
  ['circle', {cx:'8', cy:'12', r:'2.5', key:'ball'}],
  ['rect', {x:'13.5', y:'9.5', width:'5', height:'5', rx:'.5', key:'box'}],
]);
const TopView = createLucideIcon('TopView', [
  ['path', {d:'M12 2v11m-4-4 4 4 4-4', key:'direction'}],
  ['path', {d:'M7 14H5L2 21h20l-3-7h-2', key:'plane'}],
]);
const FollowCamera = createLucideIcon('FollowCamera', [
  ['rect', {x:'6', y:'6', width:'11', height:'12', rx:'2', key:'body'}],
  ['path', {d:'m17 10 5-3v10l-5-3M1 10h2m-1 4h1', key:'motion'}],
]);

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
  const [mode, setMode] = useState<TransformMode>("translate"),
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
    // Starting already owns a session. Capture before subscribe can replay a
    // frame or automatic follow can move the camera. Pause keeps that session.
    const restore = view.current?.preserveEditorCamera();
    if(current.current.instances.length===1 && current.current.selected)setFollow(true);
    const remove=props.simulation.subscribe(frame=>view.current?.displayFrame(frame));
    return ()=>{
      remove();
      view.current?.displayFrame();
      restore?.();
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
  const resetCamera = () => {
    setFollow(false);
    view.current?.reset();
  };
  return (
    <Box
      sx={{height:"100%", display:"flex", flexDirection:"column", containerType:'inline-size'}}
      onKeyDown={(e) => {
        if (
          (e.target as HTMLElement).matches("input,textarea") ||
          e.ctrlKey ||
          e.metaKey
        )
          return;
        const key = e.key.toLowerCase();
        if (error || (props.simulation && ["w", "e", "r"].includes(key))) return;
        if (["w", "e", "r", "f", "1", "0", "escape"].includes(key))
          e.preventDefault();
        if (key === "w") setMode("translate");
        if (key === "e") setMode("rotate");
        if (key === "r") setMode("scale");
        if (key === "f" && props.selected) view.current?.focus();
        if (key === "1") view.current?.top();
        if (key === "0") resetCamera();
        if (key === "escape") view.current?.cancelDrag();
      }}
    >
      {(!error || props.simulation) && <Stack direction="row" role="toolbar" aria-label="场景工具"
        sx={{alignItems:'center', flexWrap:'wrap', flexShrink:0, columnGap:1, rowGap:.5, px:1, py:.5,
          bgcolor:'background.paper', borderBottom:1, borderColor:'divider',
          '@container (max-width: 280px)':{px:.5, columnGap:.5}}}>
        <Stack direction="row" sx={{gap:.25}}>
          {props.simulation ? <Tool label="跟随" description={canFollow ? '相机跟随选中的机器人' : '选中机器人后可跟随'}
            icon={FollowCamera} disabled={!canFollow} active={canFollow&&follow} run={()=>setFollow(!follow)}/> :
            <>
              <Tool label="移动工具" hint="W" icon={Move} active={mode==='translate'} run={()=>setMode('translate')}/>
              <Tool label="旋转工具" hint="E" icon={Rotate3d} active={mode==='rotate'} run={()=>setMode('rotate')}/>
              <Tool label="缩放工具" hint="R" icon={Scale3d} active={mode==='scale'} run={()=>setMode('scale')}/>
              <Tool label="吸附" description="移动 0.1 米、旋转 15°、缩放 0.1" icon={Magnet} active={snap} run={()=>setSnap(!snap)}/>
            </>}
        </Stack>
        {!error && <Stack direction="row" role="group" aria-label="相机" sx={{
          gap:.25, pl:1, position:'relative', '&::before':{content:'""', position:'absolute', left:0, top:6,
            bottom:6, borderLeft:1, borderColor:'divider'},
          '@container (max-width: 280px)':{pl:0, '&::before':{display:'none'}},
        }}>
          <Tool label="聚焦" description="聚焦选中的对象或部件" hint="F" icon={Crosshair}
            disabled={!props.selected} run={()=>view.current?.focus()}/>
          <Tool label="显示全部对象" description="调整视野，显示全部对象和场地" icon={FrameAll} caption="显示全部"
            run={()=>{setFollow(false);view.current?.focus(true);}}/>
          <Tool label="顶视图" description="从正上方查看当前目标" hint="1" icon={TopView} caption="顶视图"
            run={()=>view.current?.top()}/>
          <Tool label="重置视角" description="恢复默认相机位置和方向" hint="0" icon={House} run={resetCamera}/>
        </Stack>}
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
        onPointerDownCapture={() => host.current?.focus({preventScroll:true})}
      >
        {error && <PlanView simulation={props.simulation} instances={props.instances}
          objects={props.objects??[]} field={!!props.world} selected={props.selected}
          follow={canFollow&&follow} onSelect={props.onSelect}/>}

      </Box>
    </Box>
  );
}

function Tool({label,description,hint,icon:Icon,caption,active,disabled,run}:{
  label:string; description?:string; caption?:string; hint?:string; icon:LucideIcon;
  active?:boolean; disabled?:boolean; run:()=>void;
}) {
  const title = description ?? label;
  return <Tooltip title={hint ? title+' · '+hint : title} describeChild>
    <span style={{display:'inline-flex'}}>
      <IconButton aria-label={label} aria-description={description} aria-keyshortcuts={hint} aria-pressed={active}
        disabled={disabled} onClick={run} sx={{
          height:32, minWidth:32, px:caption?1:0, gap:.5, fontSize:12, whiteSpace:'nowrap', borderRadius:'8px',
          color:active?'primary.main':'text.secondary', bgcolor:active?'primary.light':undefined,
          '&:hover':{bgcolor:active?'primary.light':'action.hover'},
          '&.Mui-focusVisible':{outline:'2px solid', outlineColor:'primary.main'},
          '@container (max-width: 390px)':{px:0,'& .tool-caption':{display:'none'}},
        }}>
        <Icon aria-hidden size={18} strokeWidth={1.8}/>
        {caption && <span className="tool-caption">{caption}</span>}
      </IconButton>
    </span>
  </Tooltip>;
}
