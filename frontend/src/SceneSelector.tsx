import { useEffect, useRef, useState, type MouseEvent } from "react";
import {
  Box, Button, Chip, Divider, IconButton, InputAdornment, List, ListItem,
  ListItemButton, ListItemIcon, ListItemText, Popover, TextField, Typography,
} from "@mui/material";
import { Check, ChevronDown, FolderOpen, MoreHorizontal, Plus, Search } from "lucide-react";

interface Props {
  open: boolean;
  contextMenuOpen: boolean;
  currentKey?: string;
  currentName: string;
  scenes: { key: string; id: string }[];
  busy: boolean;
  dirty: boolean;
  onOpen: () => void;
  onClose: () => void;
  onSelect: (key: string) => void;
  onCreate: () => void;
  onManage: (event: MouseEvent, key: string | null) => void;
}

export default function SceneSelector({
  open, contextMenuOpen, currentKey, currentName, scenes, busy, dirty,
  onOpen, onClose, onSelect, onCreate, onManage,
}: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState("");
  useEffect(() => { if (open) setSearch(""); }, [open]);
  const entries = currentKey && !scenes.some(scene => scene.key === currentKey)
    ? [{ key: currentKey, id: currentName }, ...scenes] : scenes;
  const filtered = entries.filter(scene => scene.id.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  const rowStyle = { minHeight: 44, borderRadius: "8px", px: 1.5 };
  const manage = (event: MouseEvent, key: string | null) => {
    event.preventDefault();
    event.stopPropagation();
    onManage(event, key);
  };

  return <>
    <Button ref={trigger} aria-label="场景" aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? "scene-selector-panel" : undefined} disabled={!currentKey}
      onClick={() => { setSearch(""); onOpen(); }} onContextMenu={event => manage(event, currentKey || null)}
      startIcon={<FolderOpen size={17} />} endIcon={<ChevronDown size={16} />}
      sx={{ borderRadius: "12px", px: 1.5, minWidth: 140, maxWidth: 240, color: "text.primary", bgcolor: open ? "action.selected" : "action.hover", whiteSpace: "nowrap" }}>
      <Typography component="span" variant="body2" noWrap>{currentName}</Typography>
    </Button>
    <Popover open={open} anchorEl={trigger.current} onClose={onClose} disableEnforceFocus={contextMenuOpen}
      anchorOrigin={{ vertical: "bottom", horizontal: "left" }} transformOrigin={{ vertical: "top", horizontal: "left" }}
      slotProps={{ paper: { id: "scene-selector-panel", role: "dialog", "aria-label": "场景管理", sx: { mt: 1, width: 400, maxWidth: "calc(100vw - 32px)", display: "flex", flexDirection: "column", borderRadius: "16px", bgcolor: "background.paper", boxShadow: 8, border: "1px solid", borderColor: "divider", overflow: "hidden" } } }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, p: 2, flexShrink: 0 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600, flex: 1 }}>场景</Typography>
        <Chip size="small" label={entries.length} />
      </Box>
      <Box sx={{ px: 2, pb: 1.5, flexShrink: 0 }}>
        <TextField fullWidth size="small" label="搜索场景" value={search} onChange={event => setSearch(event.target.value)}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><Search size={18} /></InputAdornment> } }} />
      </Box>
      <Divider />
      <List aria-label="场景列表" onContextMenu={event => manage(event, null)} sx={{ p: 1, minHeight: 0, maxHeight: 320, overflowY: "auto" }}>
        {filtered.map(scene => <ListItem key={scene.key} disablePadding onContextMenu={event => manage(event, scene.key)}
          sx={{ borderRadius: "8px", mb: 0.5, overflow: "hidden" }}
          secondaryAction={<IconButton size="small" aria-label={`管理场景 ${scene.id}`} disabled={busy} onClick={event => manage(event, scene.key)}><MoreHorizontal size={18} /></IconButton>}>
          <ListItemButton selected={scene.key === currentKey} disabled={busy || (dirty && scene.key !== currentKey)}
            onClick={() => { if (scene.key !== currentKey) onSelect(scene.key); onClose(); }} sx={{ ...rowStyle, pr: 6 }}>
            <ListItemIcon sx={{ minWidth: 32, color: scene.key === currentKey ? "primary.main" : "text.secondary" }}>
              {scene.key === currentKey ? <Check size={20} /> : <FolderOpen size={20} />}
            </ListItemIcon>
            <ListItemText primary={scene.id} slotProps={{ primary: { noWrap: true, variant: "body2" } }} />
          </ListItemButton>
        </ListItem>)}
        {!filtered.length && <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>没有匹配的场景</Typography>}
      </List>
      <Box component="footer" sx={{ p: 1, borderTop: 1, borderColor: "divider", flexShrink: 0 }}>
        <ListItemButton disabled={busy || dirty} aria-haspopup="dialog" onClick={() => { onClose(); onCreate(); }} sx={rowStyle}>
          <ListItemIcon sx={{ minWidth: 32 }}><Plus size={20} /></ListItemIcon>
          <ListItemText primary="添加场景" slotProps={{ primary: { variant: "body2" } }} />
        </ListItemButton>
      </Box>
    </Popover>
  </>;
}
