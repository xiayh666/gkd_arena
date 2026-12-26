import * as Effect from "effect/Effect";
import { useMemo, useState } from "react";
import { Box, Button, IconButton, LinearProgress, Tooltip, Typography } from "@mui/material";
import { RotateCcw } from "lucide-react";
import type { FileEntry } from "./contracts";
import { Catalog } from "./application/catalog";
import { useQuery } from "./useStore";
import { viewerTarget } from "./viewerTarget";

export default function Viewer({file}: {file: FileEntry}) {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const open = useMemo(() => canvas
    ? Effect.flatMap(Catalog, catalog => catalog.preview(file, viewerTarget(canvas, file.format)))
    : undefined, [canvas, file]);
  const {data, error, retry} = useQuery(open);

  return <Box sx={{ flex: 1, position: "relative", minHeight: 160, borderRadius: "12px",
    overflow: "hidden", bgcolor: "#f3edf7" }}>
    <Box component="canvas" ref={setCanvas} aria-label={file.name + " 三维预览"}
      onContextMenu={e => e.preventDefault()}
      sx={{ position: "absolute", inset: 0, height: "100%", width: "100%", cursor: "grab",
        "&:active": { cursor: "grabbing" } }}/>
    {!data && !error && <LinearProgress aria-label="正在载入模型"/>}
    {data && <>
      <Tooltip title="重置视角"><IconButton aria-label="重置视角" onClick={data.reset}
        sx={{ position: "absolute", right: 8, top: 8, bgcolor: "background.paper" }}><RotateCcw size={18}/></IconButton></Tooltip>
      <Typography variant="caption" sx={{ position: "absolute", bottom: 6, left: 10, pointerEvents: "none",
        color: "text.secondary", bgcolor: "rgba(255,251,255,.8)", px: 1, borderRadius: 1 }}>
        拖动旋转 · 滚轮或双指缩放
      </Typography>
    </>}
    {error && <Box sx={{ position: "absolute", inset: 0,
      display: "grid", placeContent: "center", textAlign: "center", px: 2 }}>
      <Typography variant="body2" color="text.secondary">
        {error.reason === "unsupported" ? "当前浏览器未启用 WebGL 2，可下载后查看。" : "暂时无法预览此模型，可直接下载。"}
      </Typography>
      {error.reason !== "unsupported" && <Button onClick={retry}>重新加载</Button>}
    </Box>}
  </Box>;
}
