import { useEffect, useState } from "react";
import {
  Alert, Box, Button, Chip, IconButton, MenuItem, Paper, Stack, TextField, Tooltip, Typography
} from "@mui/material";
import { Braces, Download, ExternalLink, Play } from "lucide-react";
import { absolute, type Snapshot } from "./catalog";
import { Badge, CopyButton } from "./common";

export function Endpoint({ label, path, binary = false }: { label: string; path: string; binary?: boolean }) {
  const url = new URL(path, location.origin);
  const pinned = url.searchParams.has("revision");
  url.searchParams.delete("revision");
  const action = binary ? "下载" : "在新窗口打开";
  return <Box>
    <Typography variant="subtitle2">{label}</Typography>
    <Stack direction="row" sx={{ alignItems: "center", gap: 0.5, mt: 0.5, p: 0.75,
      bgcolor: "#f3edf7", borderRadius: "8px" }}>
      <Typography sx={{ px: 0.75, fontSize: 12, fontWeight: 700, color: "primary.main" }}>GET</Typography>
      <Box component="code" sx={{ flex: 1, minWidth: 0 }}>{url.pathname + url.search}</Box>
      {pinned && <Chip size="small" label="锁定版本" sx={{ display: { xs: "none", sm: "flex" } }}/>}
      <CopyButton label={"复制" + label + "链接"} value={absolute(path)}/>
      <Tooltip title={action}>
        <IconButton href={path} download={binary || undefined} target={binary ? undefined : "_blank"} rel="noopener noreferrer"
          aria-label={action + label}>{binary ? <Download size={18}/> : <ExternalLink size={18}/>}</IconButton>
      </Tooltip>
    </Stack>
  </Box>;
}

function examples(path: string): Record<string, string> {
  const url = absolute(path);
  return {
    curl: "curl -fsS '" + url.replaceAll("'", "%27") + "'",
    Python: [
      "import json", "from urllib.request import urlopen", "",
      "with urlopen(" + JSON.stringify(url) + ", timeout=15) as response:",
      "    data = json.load(response)", "print(data)"
    ].join("\n"),
    JavaScript: [
      "const response = await fetch(" + JSON.stringify(url) + ");",
      "if (!response.ok) throw new Error(response.statusText);",
      "const data = await response.json();", "console.log(data);"
    ].join("\n")
  };
}

function TryRequest({ path }: { path: string }) {
  const [language, setLanguage] = useState("curl");
  const [busy, setBusy] = useState(false);
  const [response, setResponse] = useState<{ ok: boolean; status: string; body: string }>();
  const [attempt, setAttempt] = useState(0);
  const example = examples(path)[language];
  useEffect(() => {
    if (!attempt) return;
    const ctrl = new AbortController();
    let live = true;
    const start = performance.now();
    const timer = window.setTimeout(() => ctrl.abort(), 15000);
    (async () => {
      try {
        const res = await fetch(path, { signal: ctrl.signal });
        const body = JSON.stringify(await res.json(), null, 2);
        if (live) setResponse({ ok: res.ok, status: "HTTP " + res.status + " · " + Math.round(performance.now() - start) + " ms",
          body: body.length > 10000 ? body.slice(0, 10000) + "\n… 仅显示前 10,000 个字符" : body });
      } catch {
        if (live) setResponse({ ok: false, status: "请求失败，请检查服务后重试。", body: "" });
      } finally {
        window.clearTimeout(timer);
        if (live) setBusy(false);
      }
    })();
    return () => { live = false; ctrl.abort(); window.clearTimeout(timer); };
  }, [attempt, path]);
  return <Stack spacing={1.5}>
    <Endpoint label="请求地址" path={path}/>
    <Stack direction="row" useFlexGap sx={{ gap: 0.5, flexWrap: "wrap", alignItems: "center" }}>
      {Object.keys(examples(path)).map(key => <Chip key={key} aria-pressed={key === language} label={key}
        variant={key === language ? "filled" : "outlined"} color={key === language ? "primary" : "default"}
        onClick={() => setLanguage(key)}/>)}
      <Box sx={{ flex: 1 }}/>
      <CopyButton label="复制示例代码" value={example}/>
    </Stack>
    <Box component="code" sx={{ p: 2, whiteSpace: "pre-wrap", borderRadius: "12px", bgcolor: "#f3edf7" }}>{example}</Box>
    <Stack direction="row" sx={{ alignItems: "center", gap: 2 }}>
      <Button variant="contained" disableElevation disabled={busy} startIcon={<Play size={16}/>}
        onClick={() => { setBusy(true); setAttempt(n => n + 1); }}>发送请求</Button>
      {response && <Typography role="status" color={response.ok ? "success.main" : "error.main"}>{response.status}</Typography>}
    </Stack>
    {response?.body && <Box component="code" aria-label="响应内容"
      sx={{ p: 2, whiteSpace: "pre-wrap", bgcolor: "#f3edf7", borderRadius: "12px", maxHeight: 300, overflowY: "auto" }}>
      {response.body}
    </Box>}
  </Stack>;
}

export function APIExplorer({ snapshot }: { snapshot: Snapshot }) {
  const [scope, setScope] = useState("resources");
  const [selected, setSelected] = useState("");
  const [keyword, setKeyword] = useState("");
  const [format, setFormat] = useState("");
  const pack = snapshot.byId.get(selected);
  const formats = Array.from(new Set((pack ? [pack] : snapshot.packs).flatMap(p => p.formats))).sort();
  const params = new URLSearchParams();
  if (keyword.trim()) params.set("q", keyword.trim());
  if (format && formats.includes(format)) params.set("format", format);
  params.set("limit", "10");
  const list = scope !== "status" && !(pack && scope === "resources");
  const target = scope === "status" ? "status" : pack ?
    "resources/" + pack.id + (scope === "files" ? "/files" : "") : scope;
  const path = "/api/v1/" + target + (list ? "?" + params : "");
  const select = { flex: 1, minWidth: 136, "& .MuiOutlinedInput-root": { borderRadius: "8px" } };
  return <>
    <Paper elevation={0} sx={{ p: 3, bgcolor: "#eee7fa", borderRadius: "28px" }}>
      <Stack direction="row" useFlexGap sx={{ gap: 2, alignItems: "center", flexWrap: "wrap" }}>
        <Badge><Braces/></Badge>
        <Box sx={{ flex: 1, minWidth: 180 }}>
          <Typography variant="h5" component="h2">资源 API · v1</Typography>
          <Stack direction="row" sx={{ alignItems: "center" }}>
            <Box component="code">{absolute("/api/v1")}</Box>
            <CopyButton value={absolute("/api/v1")} label="复制服务地址"/>
          </Stack>
        </Box>
        <Button href="/api/v1/openapi.json" download="openapi.json" variant="contained" disableElevation
          startIcon={<Download size={17}/>}>OpenAPI</Button>
      </Stack>
    </Paper>
    <Stack spacing={2}>
      <Typography variant="h6" component="h2">在线调试</Typography>
      <Stack direction="row" useFlexGap sx={{ gap: 1.5, flexWrap: "wrap" }}>
        <TextField select label="接口" size="small" value={scope} onChange={e => setScope(e.target.value)} sx={select}>
          <MenuItem value="resources">资源包</MenuItem>
          <MenuItem value="files">文件</MenuItem>
          <MenuItem value="status">运行状态</MenuItem>
        </TextField>
        {scope !== "status" && <TextField select label="资源" size="small" value={pack?.id ?? "-"}
          onChange={e => { setSelected(e.target.value); setFormat(""); }} sx={{ ...select, flex: 1.5 }}>
          <MenuItem value="-">全部资源</MenuItem>
          {snapshot.packs.map(p => <MenuItem key={p.id} value={p.id}>{p.name} · v{p.version}</MenuItem>)}
        </TextField>}
        {list && <>
          <TextField size="small" label="关键词" value={keyword} onChange={e => setKeyword(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 120 } }} sx={select}/>
          <TextField select label="文件格式" size="small" value={formats.includes(format) ? format : "-"}
            onChange={e => setFormat(e.target.value === "-" ? "" : e.target.value)} sx={select}>
            <MenuItem value="-">全部格式</MenuItem>
            {formats.map(f => <MenuItem key={f} value={f}>{f}</MenuItem>)}
          </TextField>
        </>}
      </Stack>
      <TryRequest key={path} path={path}/>
      <Alert severity="info" sx={{ "& .MuiAlert-message": { overflowWrap: "anywhere" } }}>
        列表支持 limit 和 offset 分页。将返回的 download_url 与服务地址组合即可下载，链接已锁定查询时的版本。
      </Alert>
    </Stack>
    <Stack spacing={2}>
      <Typography variant="h6" component="h2">下载</Typography>
      {pack && scope !== "status" && <Endpoint label={pack.name + " · ZIP"} binary path={"/api/v1/resources/" + pack.id + "/download"}/>}
      <Endpoint label="完整资源清单" binary path="/api/v1/index.json"/>
      <Endpoint label="OpenAPI 接口定义" path="/api/v1/openapi.json"/>
    </Stack>
  </>;
}
