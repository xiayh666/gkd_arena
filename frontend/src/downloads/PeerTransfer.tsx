import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  Alert,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { Cable, PlugZap, RefreshCw, Unplug } from 'lucide-react';
import { useNotifications } from '../ui/notifications';
import { retryCovers } from './covers';
import { formatSize } from './library';
import { peer, offlineMessage } from './peer';

export function PeerStatus() {
  const state = useSyncExternalStore(peer.subscribe, peer.snapshot);
  const site = useSyncExternalStore(peer.subscribe, peer.viaSite);
  const tailscale = useSyncExternalStore(peer.subscribe, peer.viaTailscale);
  const notify = useNotifications();
  const [checking,setChecking]=useState(false);
  const text = {
    idle: '连接一体机',
    connecting: site ? '正在通过网站连接一体机' : '正在直连一体机',
    connected: site ? '已通过网站连接 · 点击重试直连' : tailscale ? '已连接一体机 · Tailscale' : '已直连一体机',
    failed: '连接中断，点击重试',
  }[state];
  const Icon = state === 'connected' ? Cable : state === 'failed' ? Unplug : PlugZap;
  async function connect() {
    if(checking)return;
    setChecking(true);
    try {
      if (site) await peer.retryDirect();
      else await peer.connect();
      if (peer.viaSite()) await peer.json('/previews', { limit: 2 * 1024 * 1024 });
      await retryCovers();
      notify(peer.viaSite() ? '已通过网站连接' : peer.viaTailscale() ? '已连接一体机 · Tailscale' : '已直连一体机', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : offlineMessage, 'warning');
    } finally {
      setChecking(false);
    }
  }
  return (
    <Tooltip title={text} placement="right">
      <IconButton
        aria-label={checking?'正在检查直连':text} aria-busy={checking}
        onClick={() => void connect()}
        color={state === 'failed' ? 'error' : state === 'connected' ? 'success' : 'default'}
        sx={{ width: 40, height: 40 }}
      >
        {checking||state === 'connecting' ? <CircularProgress size={18} /> : <Icon size={20} />}
      </IconButton>
    </Tooltip>
  );
}

type SaveRequest = {
  name: string;
  filename: string;
  path: string;
  size: number;
  hash?: string;
  archive?: boolean;
};
type SaveJob = { file: SaveRequest; done: number; speed: number; error?: string };
const SaveContext = createContext<(file: SaveRequest) => void>(() => {});
export const useSaveResource = () => useContext(SaveContext);

async function save(file: SaveRequest, signal: AbortSignal, progress: (bytes: number) => void) {
  // Coalesce small SCTP frames. The browser can spool completed Blobs to disk
  // without allocating an additional ArrayBuffer the size of a complete ZIP.
  const parts: Blob[] = [];
  let batch: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  function flush() {
    if (batch.length) parts.push(new Blob(batch));
    batch = [];
    bytes = 0;
  }
  await peer.receive(
    file.path,
    (chunk) => {
      bytes += chunk.byteLength;
      batch.push(chunk);
      if (bytes >= 2 * 1024 * 1024) flush();
    },
    {
      signal,
      restart: () => { parts.length = 0; batch = []; bytes = 0; },
      progress,
      expected: file.archive ? undefined : file.size,
      hash: file.hash,
      limit: file.size + 16 * 1024 * 1024,
    },
  );
  flush();
  const blob = new Blob(parts, { type: file.archive ? 'application/zip' : 'application/octet-stream' });
  if (file.archive) {
    // The store streams ZIP_STORE without a comment or Content-Length. Reject
    // an incomplete archive even if the upstream connection ended cleanly.
    const end = new DataView(await blob.slice(-22).arrayBuffer());
    if (blob.size < file.size || end.byteLength !== 22 || end.getUint32(0, true) !== 0x06054b50)
      throw Error('压缩包不完整，请重试');
  }
  signal.throwIfAborted();
  const a = document.createElement('a');
  const href = URL.createObjectURL(blob);
  a.href = href;
  a.download = file.filename;
  document.body.append(a);
  try {
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60000);
  }
}

export function PeerDownloads({ children }: { children: ReactNode }) {
  const active = useRef<AbortController>();
  const [job, setJob] = useState<SaveJob>();
  const notify = useNotifications();
  useEffect(() => () => active.current?.abort(), []);
  const start = useCallback(
    (file: SaveRequest) => {
      active.current?.abort();
      const controller = new AbortController();
      const signal = controller.signal;
      active.current = controller;
      setJob({ file, done: 0, speed: 0 });
      let at = performance.now(),
        last = 0;
      void save(file, signal, (done) => {
        const now = performance.now();
        if (signal.aborted || (last > 0 && done > 0 && now - at < 250)) return;
        const speed = last > 0 && done >= last ? Math.round(((done - last) * 1000) / (now - at)) : 0;
        at = now;
        last = done;
        setJob({ file, done, speed });
      })
        .then(() => {
          if (signal.aborted) return;
          setJob(undefined);
          notify(file.name + ' 已校验，正在保存', 'success');
        })
        .catch((e) => {
          if (!signal.aborted)
            setJob({ file, done: 0, speed: 0, error: e instanceof Error ? e.message : '下载失败，请重试' });
        })
        .finally(() => {
          if (active.current === controller) active.current = undefined;
        });
    },
    [notify],
  );
  const cancel = () => {
    active.current?.abort();
    setJob(undefined);
  };
  const percent = job ? Math.min(99, Math.floor((100 * job.done) / Math.max(1, job.file.size))) : 0;
  return (
    <SaveContext.Provider value={start}>
      {children}
      {job && (
        <Dialog
          open
          fullWidth
          maxWidth="xs"
          aria-labelledby="peer-save-title"
          onClose={(_, reason) => {
            if (reason === 'escapeKeyDown') cancel();
          }}
        >
          <DialogTitle id="peer-save-title">
            {job.error ? '下载失败' : job.done ? '正在下载' : '正在准备下载'}
          </DialogTitle>
          <DialogContent>
            <Stack spacing={2}>
              <Typography sx={{ overflowWrap: 'anywhere' }}>
                {job.file.name}
                {job.file.archive ? ' · ZIP' : ''}
              </Typography>
              {job.error ? (
                <Alert severity="error">{job.error}</Alert>
              ) : (
                <>
                  <LinearProgress
                    aria-label="下载进度"
                    variant={job.done ? 'determinate' : 'indeterminate'}
                    value={percent}
                    sx={{ height: 6, borderRadius: 3 }}
                  />
                  <Stack direction="row" sx={{ justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                    <Typography variant="body2" color="text.secondary">
                      {formatSize(job.done)} / {formatSize(job.file.size)}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {job.speed ? formatSize(job.speed) + '/s · ' : ''}
                      {percent}%
                    </Typography>
                  </Stack>
                </>
              )}
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button onClick={cancel}>{job.error ? '关闭' : '取消下载'}</Button>
            {job.error && (
              <Button variant="contained" startIcon={<RefreshCw size={16} />} onClick={() => start(job.file)}>
                重试
              </Button>
            )}
          </DialogActions>
        </Dialog>
      )}
    </SaveContext.Provider>
  );
}
