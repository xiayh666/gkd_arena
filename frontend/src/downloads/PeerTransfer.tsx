import {useCommand} from '../ui/useCommand';
import {reconnect, saveResource, type SaveJob, type SaveRequest} from './transfer';
import {useTaskSlot} from '../ui/useTaskSlot';
import {
  createContext,
  useCallback,
  useContext,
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
import { formatSize } from './library';
import { peer, offlineMessage } from './peer';

export function PeerStatus() {
  const state = useSyncExternalStore(peer.subscribe, peer.snapshot);
  const site = useSyncExternalStore(peer.subscribe, peer.viaSite);
  const tailscale = useSyncExternalStore(peer.subscribe, peer.viaTailscale);
  const notify = useNotifications();
  const text = {
    idle: '连接一体机',
    connecting: site ? '正在通过网站连接一体机' : '正在直连一体机',
    connected: site ? '已通过网站连接 · 点击重试直连' : tailscale ? '已连接一体机 · Tailscale' : '已直连一体机',
    failed: '连接中断，点击重试',
  }[state];
  const Icon = state === 'connected' ? Cable : state === 'failed' ? Unplug : PlugZap;
  const {busy:checking, submit} = useCommand();
  function connect() {
    return submit(reconnect(site), {
      success: message => notify(message, 'success'),
      failure: error => notify(error.message || offlineMessage, 'warning'),
    });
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

const SaveContext = createContext<(file: SaveRequest) => void>(() => {});
export const useSaveResource = () => useContext(SaveContext);

export function PeerDownloads({ children }: { children: ReactNode }) {
  const transfer = useTaskSlot();
  const [job, setJob] = useState<SaveJob>();
  const notify = useNotifications();
  const start = useCallback((file: SaveRequest) => {
    setJob({file, done: 0, speed: 0});
    void transfer.start(saveResource(file, setJob), {
      success() {
        setJob(undefined);
        notify(file.name + ' 已校验，正在保存', 'success');
      },
      failure: error => setJob({file, done: 0, speed: 0, error: error.message}),
    }, 'latest');
  }, [notify, transfer]);
  const cancel = () => {
    transfer.cancel();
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
