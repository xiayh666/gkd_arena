import { useMemo, useState } from "react";
import {
  Alert, Badge as CountBadge, Box, Button, ButtonBase, Chip, Divider, IconButton, InputAdornment,
  LinearProgress, Menu, MenuItem, Paper, Popover, Stack, TextField, Tooltip, Typography
} from "@mui/material";
import {
  ArrowDownWideNarrow, Bot, Boxes, Check, ChevronDown, ChevronRight, Cpu, Download, FileDown,
  FlaskConical, Map as FieldIcon, PackageOpen, Search, SlidersHorizontal, Star, X
} from "lucide-react";
import { type FileEntry, type Pack, type Snapshot, count, size, usePage, packs as resources } from "./catalog";
import { Batch, type BatchSelection } from "./Batch";
import { SavedFilters } from "./SavedFilters";
import { Badge, Empty } from "./common";
import { ResourceDialog, type Selection } from "./ResourceDialog";
import { FileList } from "./Files";
import { useNotifications } from "./notifications";

const iconMap = new Map([["map", FieldIcon], ["bot", Bot], ["boxes", Boxes], ["cpu", Cpu], ["flask", FlaskConical]]);
const favoritesKey = "resource-store:favorites";
const unique = (values: string[]) => Array.from(new Set(values));
const toggleValue = (values: string[], id: string) =>
  values.includes(id) ? values.filter(v => v !== id) : [...values, id];
const orders = [["default", "默认顺序"], ["name", "名称 A–Z"], ["-size", "大小从大到小"], ["size", "大小从小到大"]];
function readFavorites(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(favoritesKey) || "[]");
    return Array.isArray(list) ? list.filter(id => typeof id === "string") : [];
  } catch { return []; }
}

function VersionPicker({ choices, pack, select }: {
  choices: Pack[]; pack: Pack; select: (pack: Pack) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement>();
  return <>
    <Button size="small" aria-label={"切换 " + pack.name + " 版本"} aria-haspopup="menu"
      aria-expanded={!!anchor} endIcon={<ChevronDown size={16}/>} onClick={e => setAnchor(e.currentTarget)}
      sx={{ px: 1.2, minWidth: 0, bgcolor: "#eee7fa" }}>v{pack.version}</Button>
    <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(undefined)}>
      {choices.map(p => <MenuItem key={p.id} selected={p.id === pack.id}
        onClick={() => { select(p); setAnchor(undefined); }}>
        <Box sx={{ flex: 1 }}>v{p.version} · {size(p.size)}</Box>{p.id === pack.id && <Check size={18}/>}
      </MenuItem>)}
    </Menu>
  </>;
}

function ResourceRow({ choices, selected, favorite, select, toggle, show }: {
  choices: Pack[]; selected?: string; favorite: boolean; select: (p: Pack) => void;
  toggle: () => void; show: (p: Pack, f?: FileEntry) => void;
}) {
  const pack = choices.find(p => p.id === selected) ?? choices[0];
  const Icon = iconMap.get(pack.icon) ?? PackageOpen;
  const star = favorite ? "取消收藏" : "收藏";
  const label = pack.name + " " + pack.version;
  return <Paper component="article" aria-label={label} elevation={0}
    sx={{ bgcolor: "#f7f2fa", borderRadius: { xs: "24px", sm: pack.match ? "28px" : 4 },
      p: { xs: 1.75, sm: 2.5 }, transition: "background-color var(--motion-fast) var(--motion-standard)",
      "&:hover": { bgcolor: "#f2ecf7" } }}>
    <Stack direction="row" spacing={2} useFlexGap sx={{ alignItems: "center", flexWrap: "wrap", rowGap: 1.25 }}>
      <ButtonBase aria-label={"查看 " + label + " 详情"} onClick={() => show(pack)}
        sx={{ flex: 1, minWidth: { xs: "100%", sm: 180 }, gap: 2, justifyContent: "flex-start",
          borderRadius: "22px", textAlign: "left", "&:hover .resource-title": { color: "primary.main" } }}>
        <Badge><Icon /></Badge>
        <Box sx={{ minWidth: 0 }}>
          <Typography className="resource-title" component="div" variant="h6" sx={{ fontSize: 17, overflowWrap: "anywhere",
            display: "flex", alignItems: "center", gap: 0.5 }}>
            {pack.name}{choices.length === 1 && " · v" + pack.version}
            <ChevronRight size={16} color="#79747e"/>
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
            {pack.category} · {size(pack.size)} · {count(pack.file_count)} 个文件
          </Typography>
        </Box>
      </ButtonBase>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center", ml: "auto" }}>
        {choices.length > 1 && <VersionPicker pack={pack} choices={choices} select={select}/>}
        <Tooltip title={star}>
          <IconButton aria-label={star + " " + pack.name} aria-pressed={favorite}
            color={favorite ? "primary" : "default"} onClick={toggle}>
            <Star size={20} fill={favorite ? "currentColor" : "none"}/>
          </IconButton>
        </Tooltip>
        <Tooltip title={"下载资源包 · " + size(pack.size)}>
          <Button variant="outlined" download href={pack.download_url} aria-label={"下载 " + label}
            sx={{ borderRadius: 6, flexShrink: 0 }} startIcon={<Download size={17}/>}>下载</Button>
        </Tooltip>
      </Stack>
    </Stack>
    {pack.match && <Stack direction="row" sx={{ alignItems: "center", mt: 1, pl: { xs: 0, sm: 8 } }}>
      <Button onClick={() => show(pack, pack.match)} sx={{ px: 0, textAlign: "left", overflowWrap: "anywhere" }}>
        {pack.match.name} · {pack.match.format}
      </Button>
      <Tooltip title="单独下载此文件">
        <IconButton aria-label={"下载 " + pack.match.name} download href={pack.match.download_url}>
          <FileDown size={18}/>
        </IconButton>
      </Tooltip>
    </Stack>}
  </Paper>;
}

export function Packages({ snapshot, current, requested, favoritesOnly }: {
  snapshot: Snapshot; current: string; requested: string; favoritesOnly: boolean;
}) {
  const notify = useNotifications();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [formats, setFormats] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [files, setFiles] = useState(false);
  const [sort, setSort] = useState("default");
  const [filterMenu, setFilterMenu] = useState<HTMLElement>();
  const [sortMenu, setSortMenu] = useState<HTMLElement>();
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [favorites, setFavorites] = useState(readFavorites);
  const [details, setDetails] = useState<Selection>();
  const [batch, setBatch] = useState<BatchSelection>();
  const [limit, setLimit] = useState(40);
  const { packs, revision } = snapshot;
  const history = revision !== current;
  const categories = unique(packs.map(p => p.category));
  const allFormats = unique(packs.flatMap(p => p.formats)).sort();
  const allTags = unique(packs.flatMap(p => p.tags));
  const params = new URLSearchParams({ revision, sort });
  if (query.trim()) params.set("q", query.trim());
  for (const f of formats) params.append("format", f);
  for (const t of tags) params.append("tag", t);
  if (category) params.set("category", category);
  const filtered = !!(query.trim() || tags.length || category || formats.length);
  const searchPath = filtered || sort !== "default" ? "/api/v1/resources?limit=200&" + params : "";
  const search = usePage(resources, !files ? searchPath : "", query ? 180 : 0, true);
  const results = searchPath ? search.data?.items : packs;
  const groups = useMemo(() => {
    const rows = new Map<string, Pack[]>();
    for (const p of results ?? []) {
      if (favoritesOnly && !favorites.includes(p.series)) continue;
      if (!rows.has(p.series)) rows.set(p.series, []);
      rows.get(p.series)!.push(p);
    }
    return rows;
  }, [results, favoritesOnly, favorites]);
  const families = unique(packs.map(p => p.series)).length;
  const openBatch = () => setBatch({
    choices: Array.from(groups, ([series, values]) => values.find(p => p.id === selected[series]) ?? values[0]),
    snapshot
  });
  const show = (pack: Pack, file?: FileEntry) => setDetails({ pack, snapshot, file });
  function toggle(series: string) {
    const list = toggleValue(favorites, series);
    setFavorites(list);
    try { localStorage.setItem(favoritesKey, JSON.stringify(list)); }
    catch { notify("此浏览器仅在本次访问中保留收藏", "warning"); }
  }
  function clear() {
    setCategory(""); setFormats([]); setTags([]); setQuery(""); setLimit(40);
  }
  return <>
    {requested && revision !== requested && <Alert severity="warning">未找到指定版本，当前显示最新清单。</Alert>}
    {!favoritesOnly && <Paper elevation={0}
      sx={{ p: 3, borderRadius: { xs: "28px", sm: 5 }, bgcolor: "#eee7fa" }}>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={2} sx={{ alignItems: { sm: "center" } }}>
        <Box sx={{ flex: 1 }}>
          <Typography variant="h5" component="h2">
            {history ? "历史版本" : "已发布"} {count(families)} 个资源包
          </Typography>
          <Typography sx={{ mt: 1 }} color="text.secondary">
            {families !== packs.length && count(packs.length) + " 个版本 · "}{count(snapshot.files)} 个文件 · {size(snapshot.bytes)}
            {history && " · " + revision.slice(0, 12)}
          </Typography>
        </Box>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
          {history && <Button href="#packages">返回当前版本</Button>}
          {revision && !files && <Button variant="contained" disableElevation startIcon={<Download size={18}/>}
            disabled={!groups.size} sx={{ borderRadius: 8, px: 3, py: 1.2 }} onClick={openBatch}>批量下载</Button>}
        </Stack>
      </Stack>
    </Paper>}
    {packs.length > 0 && <>
      <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
        <TextField type="search" size="small" value={query} placeholder="搜索资源、型号或文件"
          onChange={e => { setQuery(e.target.value); setLimit(40); }}
          sx={{ flex: 1, minWidth: 155, "& .MuiOutlinedInput-root": { borderRadius: 6 } }}
          slotProps={{ htmlInput: { "aria-label": "搜索资源、型号或文件", maxLength: 120 },
            input: { startAdornment: <InputAdornment position="start"><Search size={18}/></InputAdornment>,
              endAdornment: query && <IconButton size="small" aria-label="清除搜索" onClick={() => setQuery("")}><X size={17}/></IconButton> } }}/>
        <Tooltip title="按格式和标签筛选">
          <IconButton aria-label="筛选" onClick={e => setFilterMenu(e.currentTarget)}>
            <CountBadge color="primary" badgeContent={formats.length + tags.length}><SlidersHorizontal size={20}/></CountBadge>
          </IconButton>
        </Tooltip>
        <Tooltip title="排序"><IconButton aria-label="排序" onClick={e => setSortMenu(e.currentTarget)}>
          <ArrowDownWideNarrow size={20}/></IconButton></Tooltip>
        {!favoritesOnly && <Stack direction="row" sx={{ borderRadius: 6, bgcolor: "#f2edf6", p: 0.5 }}>
          {["资源包", "文件"].map((name, i) => <Button size="small" key={name}
            aria-label={"按" + name + "浏览"} aria-pressed={files === !!i} onClick={() => setFiles(!!i)}
            sx={{ px: 2, minWidth: 0, bgcolor: files === !!i ? "#e8def8" : "transparent",
              color: files === !!i ? "#1d192b" : "text.secondary" }}>{name}</Button>)}
        </Stack>}
        {favoritesOnly && <Button variant="contained" disableElevation startIcon={<Download size={18}/>}
          disabled={!groups.size} onClick={openBatch}>批量下载</Button>}
      </Stack>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", alignItems: "center", mt: "12px !important" }}>
        {["", ...unique([...categories.slice(0, 7), ...(category ? [category] : [])])].map(c => <Chip key={c} label={c || "全部"} aria-pressed={category === c}
          color={category === c ? "primary" : "default"} variant={category === c ? "filled" : "outlined"}
          onClick={() => { setCategory(category === c ? "" : c); setLimit(40); }}/>)}
        {categories.length > 7 && <Chip label="更多分类" variant="outlined" onClick={e => setFilterMenu(e.currentTarget)}/>}
        {tags.map(t => <Chip key={"tag-" + t} label={t} onDelete={() => setTags(toggleValue(tags, t))}/>)}
        {formats.map(f => <Chip key={"fmt-" + f} label={f} onDelete={() => setFormats(toggleValue(formats, f))}/>)}
        {filtered && <Button size="small" sx={{ px: 1.5 }} onClick={clear}>重置</Button>}
        {!favoritesOnly && <SavedFilters active={filtered} current={{ query, category, formats, tags, files }}
          apply={v => {
            setQuery(v.query); setCategory(v.category); setTags(v.tags); setFormats(v.formats); setFiles(v.files); setLimit(40);
          }}/>}
      </Stack>
    </>}
    <Menu open={!!sortMenu} anchorEl={sortMenu} onClose={() => setSortMenu(undefined)}>
      {orders.map(([id,label]) => <MenuItem key={id} selected={sort === id} onClick={() => { setSort(id); setSortMenu(undefined); }}>
        <Box sx={{ flex: 1 }}>{label}</Box>{sort === id && <Check size={18}/>}
      </MenuItem>)}
    </Menu>
    <Popover open={!!filterMenu} anchorEl={filterMenu} onClose={() => setFilterMenu(undefined)}
      anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}
      slotProps={{ paper: { sx: { width: 340, p: 2.5, borderRadius: "16px", bgcolor: "#f3edf7" } } }}>
      <Stack spacing={1.5}>
        {[{ label: "分类", options: categories.length > 7 ? categories : [], value: [category], set: (v: string) => setCategory(v === category ? "" : v) },
          { label: "文件格式 · 任一匹配", options: allFormats, value: formats, set: (v: string) => setFormats(toggleValue(formats, v)) },
          { label: "标签 · 同时匹配", options: allTags, value: tags, set: (v: string) => setTags(toggleValue(tags, v)) }
        ].map(({ label, options, value, set }) =>
          !!options.length && <Box key={label}>
            <Typography variant="subtitle2" color="primary" sx={{ mb: 1 }}>{label}</Typography>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
              {options.map(v => <Chip key={v} label={v} aria-pressed={value.includes(v)}
                variant={value.includes(v) ? "filled" : "outlined"} color={value.includes(v) ? "primary" : "default"}
                onClick={() => set(v)}/>)}
            </Stack>
          </Box>)}
        <Divider/>
        <Stack direction="row" sx={{ justifyContent: "space-between" }}>
          <Button onClick={() => { setFormats([]); setTags([]); setCategory(""); }}>重置</Button>
          <Button onClick={() => setFilterMenu(undefined)}>完成</Button>
        </Stack>
      </Stack>
    </Popover>
    {!packs.length ? <Empty>暂无资源，等待发布。</Empty> : files ?
      <FileList path={"/api/v1/files?" + params} onOpen={file => show(snapshot.byId.get(file.resource)!, file)} /> :
      search.failed ? <Alert severity="error" action={<Button onClick={search.retry}>重试</Button>}>无法读取搜索结果</Alert> :
      !results ? <LinearProgress aria-label="正在搜索"/> :
      <Stack spacing={1.5}>
        {Array.from(groups).slice(0, limit).map(([series, choices]) =>
          <ResourceRow key={series} choices={choices} selected={selected[series]}
            select={p => setSelected(values => ({ ...values, [series]: p.id }))}
            favorite={favorites.includes(series)} toggle={() => toggle(series)} show={show} />)}
        {!groups.size && <Empty>{favoritesOnly && !filtered ? "在资源包旁点击星标，就能在这里找到它。" : "没有匹配的资源"}</Empty>}
        {limit < groups.size && <Button onClick={() => setLimit(n => n + 40)}>显示更多资源</Button>}
      </Stack>}
    {details && <ResourceDialog selection={details} close={() => setDetails(undefined)} />}
    {batch && <Batch batch={batch} close={() => setBatch(undefined)}/>}
  </>;
}
