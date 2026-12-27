import {useEffect, useState} from 'react';
import {Button, ButtonBase, IconButton, LinearProgress, Tooltip} from '@mui/material';
import {CheckCircle2, ChevronRight, RefreshCw} from 'lucide-react';
import {WorkspaceSettings} from '../application/settings';
import {useDownloads} from '../downloads/DownloadGate';
import {formatSize} from '../downloads/library';
import {inspectStorage} from '../downloads/persistence';
import {useServices} from '../ui/Application';
import {useCommand} from '../ui/useCommand';
import {useQuery} from '../ui/useQuery';
import {useSnapshot} from '../ui/useService';
import LogLevelSelect from './LogLevelSelect';

const statusNames = {granted:'已开启', ordinary:'未开启', unsupported:'当前浏览器不支持', unknown:'状态未知'};

export function StorageSettings({openResources}:{openResources:() => void}) {
  const library = useDownloads();
  const {data, loading, reload, update} = useQuery('browser-storage', () => inspectStorage);
  const {busy, submit} = useCommand();
  const [message, setMessage] = useState('');
  const granted = data?.status === 'granted' || (data?.status === 'ordinary' && library.persistent);
  useEffect(() => {
    const refresh = () => { if (!busy) reload(); };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [busy, reload]);
  const request = () => {
    void submit(library.persist, {
      success: enabled => {
        update(previous => ({...previous, status:enabled ? 'granted' : 'ordinary'}));
        setMessage(enabled ? '' : '浏览器未授予权限。请检查站点权限后再试。');
      },
      failure: () => setMessage('浏览器无法完成申请。请检查站点权限后再试。'),
    });
  };
  const hint = granted ? '浏览器会优先保留模型和场景。你仍可在站点设置中清除数据。'
    : data?.status === 'unsupported' ? '磁盘空间不足时，浏览器可能清理已下载的资源。'
    : data?.status === 'unknown' ? '无法确认本站的持久存储权限。'
    : data && !data.canRequest ? '可在浏览器的站点设置中管理权限。'
    : '优先保留已下载的模型和场景，减少重复下载。';
  const usage = data?.usage, quota = data?.quota;
  return <section aria-label="浏览器存储">
    <div className="preferences-heading">
      <h2>浏览器存储</h2>
      <Tooltip title="刷新存储状态"><span><IconButton aria-label="刷新存储状态" size="small"
        disabled={busy || loading} onClick={reload}><RefreshCw size={18}/></IconButton></span></Tooltip>
    </div>
    <div className="preferences-group">
      <div className="preferences-row" data-setting="persistence" tabIndex={-1}>
        <div className="preferences-label">
          <div className="preferences-status">持久存储
            <span data-granted={granted}>{granted && <CheckCircle2 size={15} aria-hidden/>}
              {granted ? '已开启' : data ? statusNames[data.status] : '正在检查'}
            </span>
          </div>
          <p>{hint}</p>
          {!granted && message && <p role="status">{message}</p>}
        </div>
        {data?.canRequest && !granted && <Button variant="outlined" disabled={busy} onClick={request}>
          {busy ? '正在申请' : message ? '重新申请' : '申请持久存储'}
        </Button>}
      </div>
    </div>
    <h3>站点数据</h3>
    <div className="preferences-group">
      <div className="preferences-row" data-setting="usage" tabIndex={-1}>
        <div className="preferences-label">
          <div className="preferences-usage">本站存储用量
            {usage !== undefined && <span>约 {formatSize(usage)}{quota !== undefined && ' / ' + formatSize(quota)}</span>}
          </div>
          {usage !== undefined && quota !== undefined &&
            <LinearProgress aria-label="本站存储用量" variant="determinate" value={Math.min(100, 100 * usage / quota)}/>}
          <p>{usage !== undefined ? '包括模型、场景和其他站点数据。用量由浏览器估算。'
            : loading ? '正在读取浏览器估算值' : '浏览器未提供用量估算'}</p>
        </div>
      </div>
      <ButtonBase className="preferences-link" onClick={openResources}>
        <span>管理本机资源</span><ChevronRight size={18} aria-hidden/>
      </ButtonBase>
    </div>
  </section>;
}

export function ConsoleSettings() {
  const app = useServices();
  const settings = app.read(WorkspaceSettings);
  const level = useSnapshot(app, settings.changes, settings.logLevel());
  return <section aria-label="仿真控制台">
    <h2>仿真控制台</h2>
    <div className="preferences-group">
      <div className="preferences-row" data-setting="level" tabIndex={-1}>
        <div className="preferences-label">日志级别
          <p>显示所选级别及以上的电控输出。更改会同步到项目控制台，并保存在当前浏览器。</p>
        </div>
        <LogLevelSelect level={level} change={value => app.dispatch(settings.setLogLevel(value))}/>
      </div>
    </div>
  </section>;
}
