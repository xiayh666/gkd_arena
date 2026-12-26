import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {Catalog, SceneDocument} from '../api';
import {
  bindDesktop, desktopCatalog, desktopProgram, desktopStatus, DesktopOffline,
  startDesktop, stopDesktop, waitForDesktop, type Snapshot,
} from './desktop-webots';
import {useNotifications} from '../ui/notifications';

type Job = {type: 'starting' | 'stopping' | 'program'; controller: AbortController};
const remembered = 'arena.desktop.connected.v1';
function wasConnected() {
  try {return window.localStorage.getItem(remembered) === 'yes';} catch {return false;}
}

// Workspace ownership and simulation ownership are independent. Polling never
// starts a world. An interrupted operation is not retried on reconnect.
export function useDesktopWebots(project: string | undefined, saved: SceneDocument | null, dirty: boolean) {
  const notify = useNotifications();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [available, setAvailable] = useState<boolean>();
  const [dialog, setDialog] = useState(false);
  const [pending, setPending] = useState<Job['type']>();
  const [probing, setProbing] = useState(false);
  const [catalog, setCatalog] = useState<{run:string; data:Catalog}>();
  const enabled = useRef(false);
  const active = useRef(true);
  const job = useRef<Job>();
  const seq = useRef(0);
  const checking = useRef(false);
  const check = useCallback(async () => {
    const n = ++seq.current;
    checking.current = true;
    try {
      const status = await desktopStatus();
      if (n === seq.current && active.current) {
        setSnapshot(status);
        setAvailable(true);
        enabled.current = true;
        try {window.localStorage.setItem(remembered, 'yes');} catch { /* optional */ }
      }
      return status;
    } catch (e) {
      if (n === seq.current && active.current) setAvailable(false);
      throw e;
    } finally {
      if (n === seq.current) checking.current = false;
    }
  }, []);
  const binding = snapshot?.binding;
  const own = !!binding && binding.project === project;
  const matches = own && available && !dirty && binding.key === saved?.key && binding.revision === saved?.revision;
  const run = matches ? binding.run : undefined;

  useLayoutEffect(() => {
    if (project) return bindDesktop(run);
  }, [project, run]);

  useEffect(() => {
    if (!project) return;
    active.current = true;
    enabled.current = wasConnected();
    const refresh = () => {
      // A status request can take longer than the poll interval. Let it time
      // out and revoke control before polling again. Manual checks still win.
      if (enabled.current && !checking.current && !document.hidden) void check().catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, 1800);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active.current = false;
      seq.current++;
      checking.current = false;
      job.current?.controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [project, check]);

  useEffect(() => {
    if (!run) return;
    let valid = true;
    void desktopCatalog(run).then(data => {
      if (valid) setCatalog({run,data});
    }).catch(() => {
      if (valid) notify('无法读取本机机器人定义，请重新连接。','warning');
    });
    return () => {valid = false;};
  }, [run, notify]);

  async function connect() {
    if (probing) return;
    setProbing(true);
    try {
      await check();
      setDialog(false);
      notify('已连接本机 Webots 服务。', 'success');
    } catch {
      setDialog(true);
    } finally {setProbing(false);}
  }

  async function checkRuntime() {
    if (!run || (await check()).binding?.run !== run) throw Error('本机仿真已切换，请核对当前场景。');
  }
  async function action(type: Job['type'], task: (signal: AbortSignal) => Promise<void>) {
    if (job.current) {
      if (type !== 'stopping' || job.current.type !== 'starting') return;
      job.current.controller.abort();
    }
    const controller = new AbortController();
    const {signal} = controller;
    job.current = {type, controller};
    setPending(type);
    try {
      await task(signal);
    } catch (e) {
      if (signal.aborted || !active.current) return;
      if (e instanceof DesktopOffline) setDialog(true);
      else notify(e instanceof Error ? e.message : '本机仿真操作失败', 'error');
    } finally {
      if (job.current?.controller === controller) {
        job.current = undefined;
        if (active.current) {
          setPending(undefined);
          if (enabled.current) void check().catch(() => {});
        }
      }
    }
  }

  async function end(id: string, signal: AbortSignal) {
    const op = await stopDesktop(id);
    await waitForDesktop(id, op, signal);
  }
  const start = (prepare: () => Promise<SceneDocument | undefined>) => action('starting', async signal => {
    if (!project) return;
    const fresh = await check();
    signal.throwIfAborted();
    if (fresh.binding) {
      if (own && binding.run === fresh.binding.run && snapshot?.scene.phase === 'failed') {
        await end(binding.run, signal);
      } else {
        throw Error('本机已有仿真，请在项目「' + fresh.binding.project + '」停止后再启动。');
      }
    }
    signal.throwIfAborted();
    const doc = await prepare();
    signal.throwIfAborted();
    if (!doc) return;
    const op = await startDesktop(project, doc);
    await check();
    await waitForDesktop(op.id, op, signal);
    signal.throwIfAborted();
    notify('本机 Webots 已启动。', 'success');
  });
  const stop = () => action('stopping', async signal => {
    if (!own) throw Error('此项目没有运行中的本机仿真。');
    await end(binding.run, signal);
    notify('本机 Webots 已停止。', 'success');
  });
  const program = (path: string, label: string) => action('program', async signal => {
    await checkRuntime();
    signal.throwIfAborted();
    const op = await desktopProgram(run!, path);
    await waitForDesktop(run!, op, signal);
    notify(label + '：完成', 'success');
  });
  return {
    snapshot, available, own, run, pending, connect, probing, dialog, setDialog, start, stop, program, checkRuntime,
    catalog: run && catalog?.run === run ? catalog.data : undefined,
  };
}
