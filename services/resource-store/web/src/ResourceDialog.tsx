import { lazy, Suspense, useState } from "react";
import {
  Box, Button, Checkbox, DialogContent, FormControlLabel,
  IconButton, LinearProgress, Stack, Tab, Tabs, Tooltip, Typography
} from "@mui/material";
import { ArrowLeft, Braces, Download, Files } from "lucide-react";
import { absolute, count, previewable, size, withDependencies, type FileEntry, type Pack, type Snapshot } from "./catalog";
import { CopyButton, StoreDialog, StoreActions } from "./common";
import { FileList } from "./Files";
import { Endpoint } from "./API";

const Viewer = lazy(() => import("./Viewer"));
export type Selection = { pack: Pack; snapshot: Snapshot; file?: FileEntry };

function FileDetails({ file, back }: { file: FileEntry; back: () => void }) {
  const [show, setShow] = useState(file.size <= 12 * 1024 * 1024);
  return <Stack sx={{ gap: 1.25, height: "100%", overflowY: "auto" }}>
    <Stack direction="row" sx={{ gap: 1, alignItems: "center" }}>
      <Tooltip title="返回文件列表"><IconButton aria-label="返回文件列表" onClick={back}><ArrowLeft size={20}/></IconButton></Tooltip>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>{file.name}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>{file.filename} · {size(file.size)}</Typography>
      </Box>
      <CopyButton label="复制文件下载链接" value={absolute(file.download_url)}/>
    </Stack>
    {previewable(file) && (show
      ? <Suspense fallback={<LinearProgress aria-label="载入预览工具"/>}><Viewer file={file}/></Suspense>
      : <Box sx={{ flex: 1, bgcolor: "#f7f2fa", minHeight: 130, borderRadius: "12px", display: "grid", placeItems: "center" }}>
          <Button variant="outlined" onClick={() => setShow(true)}>加载三维预览 · {size(file.size)}</Button>
        </Box>)}
    <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="caption" color="text.secondary">SHA-256</Typography>
        <Box component="code" sx={{ display: "block", fontSize: 12 }}>{file.sha256}</Box>
      </Box>
      <CopyButton label="复制 SHA-256" value={file.sha256}/>
    </Stack>
  </Stack>;
}

export function ResourceDialog({ selection, close }: { selection: Selection; close: () => void }) {
  const { pack, snapshot } = selection;
  const [tab, setTab] = useState(0);
  const [file, setFile] = useState(selection.file);
  const [include, setInclude] = useState(pack.requires.length > 0);
  const related = withDependencies(pack, snapshot);
  const total = include ? related.reduce((n, p) => n + p.size, 0) : pack.size;
  const bundleURL = pack.download_url + (include ? "&deps=1" : "");
  const single = tab === 0 && file;
  const href = single ? single.download_url : bundleURL;
  return <StoreDialog title={pack.name + " · v" + pack.version} close={close}>
    <Tabs value={tab} onChange={(_, next) => setTab(next)} variant="fullWidth" aria-label="资源详情"
      sx={{ mx: { xs: 1.5, sm: 3 }, minHeight: 56, flexShrink: 0, borderBottom: 1, borderColor: "divider",
        "& .MuiTabs-indicator": { height: 3, borderRadius: "3px 3px 0 0" },
        "& .MuiTab-root": { minWidth: 0, minHeight: 56, borderRadius: "8px 8px 0 0", gap: 1, px: 1,
          color: "text.secondary", fontWeight: 600, "&:hover": { bgcolor: "rgba(103,80,164,.04)" } },
        "& .Mui-selected": { bgcolor: "rgba(103,80,164,.08)", color: "primary.main" } }}>
      <Tab icon={<Files size={20}/>} label={"文件 " + count(pack.file_count)} iconPosition="start"
        id="files-tab" aria-controls="files-panel"/>
      <Tab icon={<Braces size={20}/>} label="API 接入" iconPosition="start" id="api-tab" aria-controls="api-panel"/>
    </Tabs>
    <DialogContent sx={{ display: "flex", flexDirection: "column", minHeight: 0,
      py: 2, px: { xs: 1.5, sm: 3 }, gap: 1.5 }}>
      <Box role="tabpanel" aria-labelledby="files-tab" id="files-panel" hidden={tab !== 0}
        sx={{ display: tab === 0 ? "flex" : "none", flexDirection: "column", minHeight: 0, flex: 1 }}>
        <Box sx={{ display: file ? "none" : "flex", flexDirection: "column", gap: 1.5, flex: 1, minHeight: 0 }}>
          {pack.description && <Typography variant="body2" color="text.secondary">{pack.description}</Typography>}
          <FileList path={pack.files_url} inside onOpen={setFile}/>
        </Box>
        {tab === 0 && file && <FileDetails file={file} back={() => setFile(undefined)}/>}
      </Box>
      {tab === 1 && <Stack role="tabpanel" aria-labelledby="api-tab" id="api-panel" spacing={2}>
        <Endpoint label="资源详情" path={pack.url}/>
        <Endpoint label="文件列表" path={pack.files_url}/>
        <Endpoint label="资源包下载" path={bundleURL} binary/>
        {file && <Endpoint label={file.name} path={file.download_url} binary/>}
      </Stack>}
    </DialogContent>
    <StoreActions>
      {!single && pack.requires.length > 0 && <FormControlLabel sx={{ mr: "auto", ml: -1,
        "& .MuiTypography-root": { fontSize: 13 } }}
        control={<Checkbox size="small" checked={include} onChange={e => setInclude(e.target.checked)}/>}
        label={"包含依赖（" + related.slice(1).map(p => p.name).join("、") + "）"}/>}
      <Button onClick={close}>关闭</Button>
      <Button href={href} download={single ? single.filename : pack.id + ".zip"} variant="contained"
        disableElevation startIcon={<Download size={16}/>}>
        {single ? "下载文件 · " + size(single.size) : "下载 ZIP · " + size(total)}
      </Button>
    </StoreActions>
  </StoreDialog>;
}
