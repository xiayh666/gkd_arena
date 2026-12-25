import { useEffect, useRef, useState } from "react";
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
import {useNotifications} from "./notifications";
import { SceneView, type Pose } from "./scene-view";
import type { SceneInstance, SceneObject, VisualModel, SceneWorld } from "./api";
interface Props {
  instances: SceneInstance[];
  objects?:SceneObject[];
  world?:SceneWorld|null;
  models?: Record<string,VisualModel>;
  selected: string | null;
  focusRequest?:number;
  disabled: boolean;
  onReady?:()=>void;
  onLoadError?:(message:string)=>void;
  onSelect: (id: string | null) => void;
  onChange: (id: string, pose: Pose) => void;
}
export default function SceneViewport(props: Props) {
  const theme = useTheme();
  const notify=useNotifications();
  const host = useRef<HTMLDivElement>(null),
    view = useRef<SceneView | null>(null),
    current = useRef(props),
    fitted = useRef(false);
  current.current = props;
  const [mode, setMode] = useState<"translate" | "rotate">("translate"),
    [snap, setSnap] = useState(false),
    [error, setError] = useState("");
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
          modelError:()=>{notify("机器人 PROTO 预览加载失败", "error");current.current.onLoadError?.("机器人 PROTO 预览加载失败");},
          ready:()=>current.current.onReady?.(),
        },
      );
      view.current = scene;
      scene.sync(
        current.current.instances,
        current.current.selected,
        current.current.disabled,
        current.current.models,
        current.current.objects,
      );
      scene.setWorld(current.current.world,()=>{notify("场地加载失败，请检查世界资源", "error");current.current.onLoadError?.("场地加载失败");});
      scene.focus(true);
    } catch {
      current.current.onLoadError?.("无法创建三维场景视图，请检查WebGL支持");
      setError(
        "无法创建三维视图，请检查浏览器 WebGL 支持。仍可在属性面板编辑位姿。",
      );
      return;
    }
    return () => {
      scene.dispose();
      view.current = null;
    };
  }, []);
  useEffect(() => {
    view.current?.sync(props.instances, props.selected, props.disabled, props.models,props.objects);
    if ((props.instances.length||(props.objects?.length||0)) && !fitted.current && view.current) {
      view.current.focus(true);
      fitted.current = true;
    }
  }, [props.instances, props.selected, props.disabled, props.models,props.objects]);
  useEffect(() => {view.current?.setWorld(props.world,()=>{notify("场地加载失败，请检查世界资源", "error");current.current.onLoadError?.("场地加载失败");});},[props.world]);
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
        <ToggleButtonGroup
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
        />
        <Button
          size="small"
          onClick={() => view.current?.focus()}
          disabled={!props.selected}
        >
          聚焦
        </Button>
        <Button size="small" onClick={() => view.current?.focus(true)}>
          全景
        </Button>
        <Button size="small" onClick={() => view.current?.top()}>
          俯视
        </Button>
        <Button size="small" onClick={() => view.current?.reset()}>
          重置视角
        </Button>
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
        {error && <Typography sx={{ p: 2 }}>{error}</Typography>}
      </Box>
    </Box>
  );
}
