import {useThumbnail} from '../downloads/thumbnail';
import {useServices} from '../ui/Application';
import {DownloadService} from '../downloads/library';
import {robotKey} from './robot-definition';
import {Bot} from 'lucide-react';
import { Box, Typography, Skeleton } from "@mui/material";
import {usePreviewFrame} from "../models/usePreviewFrame";
import type { VisualModel } from "../api";
export default function RobotPreview({
  name,
  version,
  visual,
}: {
  name: string;
  version: string | null;
  visual?: VisualModel | null;
}) {
  const key=robotKey({definition_id:name,version}),frame=usePreviewFrame(key);
  const downloads = useServices().read(DownloadService);
  const poster = useThumbnail(visual);
  return (
    <Box
      onDragStartCapture={event=>event.preventDefault()}
      data-robot-surface={key}
      data-robot-preview-model={frame?.model}
      data-robot-poster={frame?.image||poster}
      sx={{
        viewTransitionName: `robot-${name.replace(/[^a-zA-Z0-9_-]/g,"-")}`,
        height: 400,
        position: "relative",
        userSelect: "none",
        overflow: "hidden",
        bgcolor: "background.default",
        color: "text.primary",
      }}
    >
      {visual && (frame || (downloads.enabled && poster)) ? (
        <Box
          component="img"
          draggable={false}
          src={frame?.image||poster}
          alt={name + " 机器人预览"}
          sx={{
            position: "absolute",
            top: 0,
            left: 0,
            width: "100%",
            height: "100%",
            objectFit: "contain",
            pointerEvents: "none",
          }}
        />
      ) : visual && downloads.enabled ? (
        <Box sx={{height:"75%", display:"grid", placeItems:"center", color:"text.secondary"}}><Bot size={64}/></Box>
      ) : visual ? <Skeleton variant="rectangular" sx={{position:"absolute",inset:0,height:"100%",bgcolor:"action.hover"}}/> : (
        <Box sx={{ height: "65%", display: "grid", placeItems: "center" }}>
          <Typography variant="body2" sx={{ color: "rgba(29,27,32,.55)" }}>
            未关联模型
          </Typography>
        </Box>
      )}
      <Box
        sx={{
          position: "absolute",
          inset: 0,
          background:
            "linear-gradient(180deg, transparent 68%, rgba(255,251,255,.65) 80%, #fffbff 100%)",
          pointerEvents: "none",
        }}
      />
      <Box
        data-robot-caption
        sx={{
          position: "absolute",
          bottom: 28,
          left: 20,
          right: 20,
          textAlign: "center",
        }}
      >
        <Typography
          component="h2"
          variant="h5"
          sx={{
            viewTransitionName: `robot-title-${name.replace(/[^a-zA-Z0-9_-]/g,"-")}`,
            fontWeight: 700,
            fontFamily: '"Roboto", "Arial", sans-serif',
            letterSpacing: ".04em",
            lineHeight: 1.4,
            overflowWrap: "anywhere",
            textShadow: "0 1px 6px rgba(255,251,255,.9)",
          }}
        >
          {name}
        </Typography>
        {version && (
          <Typography
            variant="caption"
            sx={{ display: "block", mt: 0.5, color: "rgba(29,27,32,.72)" }}
          >
            版本 {version}
          </Typography>
        )}
      </Box>
    </Box>
  );
}
