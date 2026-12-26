import { useEffect, useRef, useState } from "react";
import {
  Alert, Box, Button, ButtonBase, IconButton, InputAdornment, LinearProgress, MenuItem, Pagination,
  Paper, Stack, TextField, Tooltip, Typography
} from "@mui/material";
import { Box as Cube, Download, File, Search } from "lucide-react";
import { absolute, count, previewable, size, usePage, files, type FileEntry } from "./catalog";
import { CopyButton, Empty } from "./common";

export function FileList({ path, onOpen, inside = false }: {
  path: string; onOpen: (file: FileEntry) => void; inside?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [format, setFormat] = useState("");
  const [cursor, setCursor] = useState({ key: "", page: 1 });
  const list = useRef<HTMLDivElement>(null);
  const target = new URL(path, location.origin);
  if (group) target.searchParams.set("group", group);
  if (format) target.searchParams.set("format", format);
  if (query.trim()) target.searchParams.set("q", query.trim());
  const key = target.search;
  const page = cursor.key === key ? cursor.page : 1;
  const limit = inside ? 30 : 20;
  target.searchParams.set("limit", String(limit));
  target.searchParams.set("offset", String((page - 1) * limit));
  const { data, failed, retry } = usePage(files, target.pathname + target.search,
    query || target.searchParams.get("q") ? 160 : 0);
  const [filters, setFilters] = useState<{ groups?: string[]; formats: string[] }>({ formats: [] });
  useEffect(() => {
    if (!data) return;
    setFilters(data.facets);
    list.current?.scrollTo(0, 0);
  }, [data]);
  const select = (label: string, values: string[], value: string, change: (v: string) => void) =>
    values.length > 1 && <TextField select size="small" value={value} onChange={e => change(e.target.value)}
      sx={{ flex: { xs: 1, sm: "0 1 auto" }, minWidth: 94, maxWidth: { sm: 160 },
        "& .MuiInputBase-root": { borderRadius: "8px", fontSize: 13, height: 36 } }}
      slotProps={{ select: { displayEmpty: true, SelectDisplayProps: { "aria-label": label } } }}>
      <MenuItem value="">全部{label}</MenuItem>
      {values.map(v => <MenuItem key={v} value={v}>{v}</MenuItem>)}
    </TextField>;
  return <Stack sx={{ minHeight: 0, flex: inside ? 1 : undefined, gap: inside ? 1.25 : 1.5 }}>
    {inside && <Stack direction="row" useFlexGap sx={{ flexWrap: "wrap", gap: 1, alignItems: "center" }}>
      <TextField size="small" type="search" value={query} placeholder="搜索文件名、部件或摘要"
        onChange={e => setQuery(e.target.value)}
        slotProps={{ htmlInput: { "aria-label": "搜索文件", maxLength: 120 },
          input: { startAdornment: <InputAdornment position="start"><Search size={17}/></InputAdornment> } }}
        sx={{ flex: 1, minWidth: { xs: "100%", sm: 170 }, "& .MuiInputBase-root": { fontSize: 13, borderRadius: "8px", height: 36 } }}/>
      {select("分组", filters.groups ?? [], group, setGroup)}
      {select("格式", filters.formats, format, setFormat)}
    </Stack>}
    <Box ref={list} sx={inside ? { flex: 1, minHeight: 0, overflowY: "auto", overscrollBehavior: "contain" } : {}}>
      {!data && !failed && <LinearProgress aria-label="正在查找文件"/>}
      {failed && <Alert severity="error" action={<Button onClick={retry}>重试</Button>}>文件列表加载失败</Alert>}
      {data && !data.items.length && <Empty>没有匹配的文件</Empty>}
      {data?.items.map(file => {
        const Icon = previewable(file) ? Cube : File;
        return <Paper component="article" key={file.download_url} elevation={0}
          sx={{ display: "flex", alignItems: "center", py: 0.75, bgcolor: inside ? "transparent" : "#f7f2fa",
            px: inside ? 0 : { xs: 1, sm: 2.5 }, mb: inside ? 0 : 1.25,
            borderBottom: inside ? 1 : 0, borderColor: "divider", borderRadius: inside ? 0 : "24px" }}>
          <ButtonBase aria-label={"查看 " + file.name} onClick={() => onOpen(file)}
            sx={{ flex: 1, minWidth: 0, justifyContent: "flex-start", gap: 1.5, py: 0.7, px: 0.5, textAlign: "left", borderRadius: "8px",
              "&:hover": { bgcolor: "rgba(103,80,164,.05)" } }}>
            <Box sx={{ display: { xs: "none", sm: "flex" }, color: "primary.main" }}><Icon size={20}/></Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" component="div" sx={{ fontWeight: 500, overflowWrap: "anywhere" }}>
                {file.name}
              </Typography>
              <Typography component="div" sx={{ color: "text.secondary", fontSize: 13, overflowWrap: "anywhere" }}>
                {!inside && file.resource_name + " " + file.version + " · "}{file.format} · {size(file.size)}
                {inside && file.group && " · " + file.group}
              </Typography>
            </Box>
          </ButtonBase>
          <CopyButton label={"复制下载链接 " + file.name} value={absolute(file.download_url)}/>
          <Tooltip title={"下载 " + file.filename}>
            <IconButton href={file.download_url} download={file.filename} aria-label={"下载 " + file.name}
              color="primary"><Download size={18}/></IconButton>
          </Tooltip>
        </Paper>;
      })}
    </Box>
    {data && data.total > 0 && <Stack direction="row" useFlexGap
      sx={{ flexWrap: "wrap", gap: 1, justifyContent: "space-between", alignItems: "center" }}>
      <Typography color="text.secondary" sx={{ fontSize: 13 }}>共 {count(data.total)} 个文件</Typography>
      {data.total > limit && <Pagination size="small" color="primary" siblingCount={0} count={Math.ceil(data.total / limit)}
        page={page} onChange={(_, next) => {
          setCursor({ key, page: next });
          if (!inside) list.current?.scrollIntoView({ block: "start" });
        }}/>}
    </Stack>}
  </Stack>;
}
