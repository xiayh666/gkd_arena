import * as Effect from "effect/Effect";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Clipboard } from "./application/store";
import { useStore } from "./useStore";
import { Box, Dialog, DialogActions, DialogTitle, IconButton, Tooltip, Typography } from "@mui/material";
import { Copy, X } from "lucide-react";
import { useNotifications } from "./notifications";

export function Badge({ children }: { children: ReactNode }) {
  return <Box sx={{ p: 1.5, display: "flex", flexShrink: 0, color: "#4f378b",
    bgcolor: "#e8def8", borderRadius: 4 }}>{children}</Box>;
}

export function CopyButton({ label, value }: { label: string; value: string }) {
  const notify = useNotifications();
  const store = useStore();
  const [copied, setCopied] = useState(false);
  const cancel = useRef<() => void>();
  useEffect(() => () => cancel.current?.(), [value]);
  function copy(target: HTMLElement) {
    cancel.current?.();
    cancel.current = store.observe(Effect.gen(function*() {
      const clipboard = yield* Clipboard;
      yield* clipboard.write(value, target);
      notify("已复制", "success");
      setCopied(true);
    }), () => window.prompt(label, value));
  }
  return <Tooltip title={copied ? "已复制" : label} onClose={() => setCopied(false)}>
    <IconButton aria-label={label} onClick={event => void copy(event.currentTarget)}>
      <Copy size={18} />
    </IconButton>
  </Tooltip>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <Typography sx={{ textAlign: "center", py: 6, color: "text.secondary" }}>{children}</Typography>;
}

export function StoreDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const titleID = useId();
  return <Dialog open onClose={close} maxWidth={false} aria-labelledby={titleID}
    slotProps={{ paper: { sx: {
      width: 760, height: 620, maxWidth: { xs: "calc(100vw - 16px)", sm: "calc(100vw - 48px)" },
      maxHeight: { xs: "calc(100dvh - 24px)", sm: "calc(100dvh - 48px)" }, m: 1, borderRadius: "12px",
      bgcolor: "background.paper", backgroundImage: "none",
      boxShadow: "0 16px 48px rgba(29,27,32,.18), 0 3px 10px rgba(29,27,32,.10)"
    } } }}>
    <DialogTitle id={titleID} sx={{ px: { xs: 2, sm: 3 }, py: 1.25, borderBottom: 1,
      borderColor: "divider", bgcolor: "rgba(103,80,164,.035)", display: "flex", alignItems: "center", gap: 1 }}>
      <Box component="span" sx={{ flex: 1, minWidth: 0, fontWeight: 600, fontSize: 18,
        overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>{title}</Box>
      <Tooltip title="关闭"><IconButton aria-label="关闭" onClick={close}><X size={20}/></IconButton></Tooltip>
    </DialogTitle>
    {children}
  </Dialog>;
}

export function StoreActions({ children }: { children: ReactNode }) {
  return <DialogActions sx={{ flexWrap: "wrap", rowGap: 0.75, px: { xs: 1.5, sm: 3 }, py: 1.5, borderTop: 1,
      borderColor: "divider", bgcolor: "rgba(103,80,164,.025)",
      "& .MuiButton-root": { borderRadius: "8px", minHeight: 34, px: 1.75, py: 0.5, fontSize: 13 } }}>
    {children}
  </DialogActions>;
}
