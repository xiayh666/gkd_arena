import { useState } from "react";
import { Bookmark, BookmarkPlus } from "lucide-react";
import { Button, Chip, IconButton, Popover, Stack, TextField, Tooltip, Typography } from "@mui/material";
import { useNotifications } from "./notifications";

export type FilterSpec = { query: string; category: string; formats: string[]; tags: string[]; files: boolean };
type Preset = FilterSpec & { name: string };
const key = "resource-store:saved-filters";
const strings = (value: unknown) => Array.isArray(value) && value.every(s => typeof s === "string");
function read(): Preset[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "[]");
    return saved.filter((p: Preset) => typeof p.name === "string" && typeof p.query === "string" &&
      typeof p.category === "string" && typeof p.files === "boolean" && strings(p.formats) && strings(p.tags));
  } catch { return []; }
}

export function SavedFilters({ current, active, apply }: {
  current: FilterSpec; active: boolean; apply: (preset: FilterSpec) => void;
}) {
  const notify = useNotifications();
  const [presets, setPresets] = useState(read);
  const [anchor, setAnchor] = useState<HTMLElement>();
  const [name, setName] = useState("");
  const duplicate = presets.some(p => p.name === name.trim());
  function update(next: Preset[]) {
    setPresets(next);
    try { localStorage.setItem(key, JSON.stringify(next)); }
    catch { notify("当前浏览器仅在本次访问中保留筛选", "warning"); }
  }
  return <>
    {active && <Tooltip title="保存当前筛选">
      <IconButton size="small" aria-label="保存当前筛选" onClick={e => {
        setName([current.query.trim(), current.category, ...current.tags, ...current.formats].filter(Boolean).join(" · ").slice(0, 30));
        setAnchor(e.currentTarget);
      }}><BookmarkPlus size={19}/></IconButton>
    </Tooltip>}
    {presets.length > 0 && <Stack direction="row" useFlexGap
      sx={{ alignItems: "center", flexWrap: "wrap", flexBasis: "100%", gap: 1, mt: 0.5 }}>
      <Typography variant="body2" color="text.secondary">我的筛选</Typography>
      {presets.map(p => <Chip key={p.name} icon={<Bookmark size={15}/>} label={p.name}
        onClick={() => apply(p)} onDelete={() => update(presets.filter(v => v !== p))}/>)}
    </Stack>}
    <Popover open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(undefined)}
      anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
      slotProps={{ paper: { sx: { bgcolor: "#f3edf7", p: 2.5, width: 320 } } }}>
      <Stack component="form" spacing={2} onSubmit={e => {
        e.preventDefault();
        if (!name.trim() || duplicate) return;
        update([...presets, { ...current, name: name.trim() }]);
        setAnchor(undefined);
        notify("已保存到此浏览器", "success");
      }}>
        <Typography variant="subtitle1">保存当前筛选</Typography>
        <TextField autoFocus size="small" label="名称" value={name} onChange={e => setName(e.target.value)}
          error={duplicate} helperText={duplicate ? "名称已使用" : undefined}
          slotProps={{ htmlInput: { maxLength: 30 } }} sx={{ "& .MuiOutlinedInput-root": { borderRadius: "8px" } }}/>
        <Stack direction="row" sx={{ justifyContent: "flex-end", gap: 1 }}>
          <Button onClick={() => setAnchor(undefined)}>取消</Button>
          <Button type="submit" variant="contained" disableElevation disabled={!name.trim() || duplicate}>保存</Button>
        </Stack>
      </Stack>
    </Popover>
  </>;
}
