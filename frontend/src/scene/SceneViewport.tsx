import {useServices} from '../ui/Application';
import {DownloadGate} from '../downloads/DownloadGate';
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  useTheme,
} from "@mui/material";
import {useNotifications} from "../ui/notifications";
import { SceneView, type Pose } from "./scene-view";
import type { SceneInstance, SceneObject, VisualModel, SceneWorld } from "../api";
import {PlanView} from '../simulation/PlanView';
import type {LiveView, SimulationFrame} from '../simulation/runtime';
export type ViewportMarker = {
  id: string;
  robot: string;
  meshes?: readonly string[];
  label: string;
  detail: string;
  tone: 'healthy' | 'fault' | 'idle';
  select: () => void;
};

interface Props {
  markers?: readonly ViewportMarker[];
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
  onSelect: (id: string | null) => void;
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
  const markerElements = useRef(new Map<string, HTMLButtonElement>());
  const [follow,setFollow]=useState(false);
  const canFollow = !!props.simulation && props.instances.some(r=>r.id===props.selected);
  useEffect(() => {
    if (!host.current) return;
    let scene: SceneView;
    try {
      scene = new SceneView(
        host.current,
        (id) => current.current.onSelect(id),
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
    view.current?.setMarkers((props.markers ?? []).flatMap(marker => {
      const element = markerElements.current.get(marker.id);
      return element ? [{...marker, element}] : [];
    }));
  }, [app, props.realtime, props.markers]);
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
      <Stack
        direction="row"
        spacing={1}
        sx={{
          alignItems: "center",
          flexWrap: "wrap",
          px: 1,
          py: 0.5,
          borderBottom: 1,
          borderColor: "divider",
        }}
      >
        {props.simulation ? <>
          <LiveReadout simulation={props.simulation} selected={props.selected}/>
          <ToggleButton size="small" value="follow" disabled={!canFollow} selected={canFollow&&follow}
            onChange={()=>setFollow(!follow)}>跟随</ToggleButton>
        </> : error ? <Typography variant="caption">在属性面板编辑位置和朝向</Typography> : <><ToggleButtonGroup
          size="small"
          exclusive
          value={mode}
          onChange={(_, value) => {
            if (value) setMode(value);
          }}
          aria-label="场景编辑工具"
        >
          <ToggleButton value="translate" aria-label="移动工具">
            移动
          </ToggleButton>
          <ToggleButton value="rotate" aria-label="旋转工具">
            旋转
          </ToggleButton>
        </ToggleButtonGroup>
        <FormControlLabel
          sx={{ mr: 0 }}
          control={
            <Checkbox
              size="small"
              checked={snap}
              onChange={(e) => setSnap(e.target.checked)}
            />
          }
          label="吸附"
        /></>}
        {!error && <><Button
          size="small"
          onClick={() => view.current?.focus()}
          disabled={!props.selected}
        >
          聚焦
        </Button>
        <Button size="small" onClick={() => {setFollow(false);view.current?.focus(true);}}>
          全景
        </Button>
        <Button size="small" onClick={() => view.current?.top()}>
          俯视
        </Button>
        <Button size="small" onClick={() => {setFollow(false);view.current?.reset();}}>
          重置视角
        </Button></>}
      </Stack>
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
        {!error && <Box sx={{position:'absolute', inset:0, pointerEvents:'none', zIndex:1, overflow:'hidden'}}>
          {props.markers?.map(marker => <button key={marker.id} type="button" hidden
            ref={element => {
              if (element) markerElements.current.set(marker.id, element);
              else markerElements.current.delete(marker.id);
            }}
            className="scene-status-marker" data-tone={marker.tone}
            aria-label={marker.label + ' · ' + marker.detail} title={marker.detail}
            onPointerDown={event => event.stopPropagation()} onClick={marker.select}>
            <span aria-hidden="true"/><span>{marker.label}</span>
          </button>)}
        </Box>}
        {error && <PlanView simulation={props.simulation} instances={props.instances}
          objects={props.objects??[]} field={!!props.world} selected={props.selected}
          follow={canFollow&&follow} onSelect={props.onSelect}/>}

      </Box>
    </Box>
  );
}

function LiveReadout({simulation,selected}:{simulation:LiveView;selected:string|null}) {
  const [frame,record]=useState<SimulationFrame>();
  useEffect(()=>{
    let next=0;
    return simulation.subscribe(value=>{
      if(value.ms>=next || value.paused){record(value);next=value.ms+120;}
    });
  },[simulation]);
  const pose=frame?.poses.find(row=>row.id===selected);
  return <Stack direction="row" sx={{alignItems:'center',gap:1.5,flexWrap:'wrap',fontVariantNumeric:'tabular-nums',
    fontSize:12.5,flex:1,color:'text.secondary'}}>
    {pose && <span aria-label="仿真位置">{'XYZ  '+pose.base.slice(0,3).map(x=>x.toFixed(3)).join('  ')+' m'}</span>}
    {pose?.q && <Box component="span" sx={{color:pose.enabled?'success.main':'text.secondary'}}>
      {pose.program?pose.initializing?'云台回中':pose.enabled?'电控已使能':'待解锁':'电控已停止'}
    </Box>}
  </Stack>;
}
