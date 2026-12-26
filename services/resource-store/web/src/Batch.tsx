import { useState } from "react";
import { Box, Button, Checkbox, DialogContent, FormControlLabel, List, ListItemButton, Stack, Typography } from "@mui/material";
import { Download } from "lucide-react";
import { absolute, count, size, withDependencies, type Pack, type Snapshot } from "./catalog";
import { CopyButton, StoreActions, StoreDialog } from "./common";

export type BatchSelection = { choices: Pack[]; snapshot: Snapshot };
const max = 100;

export function Batch({ batch: { choices, snapshot }, close }: { batch: BatchSelection; close: () => void }) {
  const [ids, setIds] = useState<string[]>(() => choices.length > max ? [] : choices.map(p => p.id));
  const [deps, setDeps] = useState(true);
  const chosen = new Set(ids);
  const included = new Set(ids);
  const hasDependencies = choices.some(p => p.requires.length);
  if (deps) {
    for (const id of chosen) {
      for (const p of withDependencies(snapshot.byId.get(id)!, snapshot)) included.add(p.id);
    }
  }
  const total = Array.from(included).reduce((n, id) => n + snapshot.byId.get(id)!.size, 0);
  const params = new URLSearchParams({ revision: snapshot.revision });
  for (const id of chosen) params.append("resource", id);
  if (deps) params.set("deps", "1");
  const url = "/api/v1/download?" + params;
  const toggle = (id: string) => setIds(old => old.includes(id) ? old.filter(v => v !== id) : [...old, id]);
  return <StoreDialog title="批量下载" close={close}>
    <Stack direction="row" sx={{ px: 3, py: 1, gap: 1, alignItems: "center", borderBottom: 1, borderColor: "divider" }}>
      {choices.length <= max && <FormControlLabel control={<Checkbox size="small"
        checked={ids.length === choices.length} indeterminate={ids.length > 0 && ids.length < choices.length}
        onChange={e => setIds(e.target.checked ? choices.map(p => p.id) : [])}/>} label="全选"/>}
      <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
        已选 {ids.length} 个{included.size > ids.length && "，自动包含 " + (included.size - ids.length) + " 个依赖"}
        {choices.length > max && "，每次最多选择 " + max + " 个"}
      </Typography>
      {ids.length > 0 && <CopyButton label="复制批量下载链接" value={absolute(url)}/>}
    </Stack>
    <DialogContent sx={{ py: 1, px: { xs: 1.5, sm: 3 } }}>
      <List disablePadding>
        {choices.map(pack => {
          const selected = chosen.has(pack.id);
          const required = included.has(pack.id) && !selected;
          return <ListItemButton key={pack.id} role="checkbox" aria-checked={selected}
            aria-label={pack.name + " " + pack.version} disabled={ids.length >= max && !selected}
            onClick={() => toggle(pack.id)} sx={{ px: 0, gap: 0.75, borderRadius: "8px" }}>
            <Checkbox size="small" checked={selected} indeterminate={required} tabIndex={-1} disableRipple
              sx={{ pointerEvents: "none" }} slotProps={{ input: { "aria-hidden": true } }}/>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography sx={{ fontWeight: 500, overflowWrap: "anywhere" }}>{pack.name} · v{pack.version}</Typography>
              <Typography variant="body2" color="text.secondary">
                {required ? "作为依赖包含" : count(pack.file_count) + " 个文件"}
              </Typography>
            </Box>
            <Typography variant="body2">{size(pack.size)}</Typography>
          </ListItemButton>;
        })}
      </List>
      {Array.from(included).filter(id => !choices.some(p => p.id === id)).map(id => {
        const pack = snapshot.byId.get(id)!;
        return <Typography variant="body2" key={id} sx={{ px: 2, py: 1 }}>包含依赖 · {pack.name} · {size(pack.size)}</Typography>;
      })}
    </DialogContent>
    <StoreActions>
      {hasDependencies && <FormControlLabel sx={{ mr: "auto", "& .MuiTypography-root": { fontSize: 13 } }}
        control={<Checkbox size="small" checked={deps} onChange={e => setDeps(e.target.checked)}/>}
        label="自动包含依赖"/>}
      <Button onClick={close}>取消</Button>
      <Button disabled={!ids.length} href={url} download="resources.zip" variant="contained" disableElevation
        startIcon={<Download size={16}/>}>下载 ZIP · {size(total)}</Button>
    </StoreActions>
  </StoreDialog>;
}
