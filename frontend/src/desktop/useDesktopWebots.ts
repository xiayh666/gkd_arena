import * as Effect from 'effect/Effect';
import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {Catalog, SceneDocument} from '../api';
import {lifetime, listen} from '../core/lifetime';
import {fromPromise, observe, poll, run as execute} from '../core/tasks';
import {useTaskSlot} from '../ui/useTaskSlot';
import {
  bindDesktop, desktopCatalog, desktopProgram, statusTask, DesktopOffline,
  startTask, stopTask, waitForDesktop, type Snapshot,
} from './desktop-webots';
import {useNotifications} from '../ui/notifications';

type Job = 'starting' | 'stopping' | 'program';
const remembered = 'arena.desktop.connected.v1';
function wasConnected() {
  try {return window.localStorage.getItem(remembered) === 'yes';} catch {return false;}
}

const end = (id: string) => Effect.flatMap(stopTask(id), op => waitForDesktop(id, op));

// This compatibility hook is not mounted by the hosted browser editor.
// Polling never starts a world or replays an interrupted command.
export function useDesktopWebots(project: string | undefined, saved: SceneDocument | null, dirty: boolean) {
  const notify = useNotifications();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [available, setAvailable] = useState<boolean>();
  const [dialog, setDialog] = useState(false);
  const [pending, setPending] = useState<Job>();
  const [probing, setProbing] = useState(false);
  const [catalog, setCatalog] = useState<{run:string; data:Catalog}>();
  const enabled = useRef(false);
  const job = useRef<Job>();
  const commands = useTaskSlot(), reads = useTaskSlot(), connection = useTaskSlot();
  const check = useCallback((manual = false) => {
    if (!manual && (!enabled.current || reads.busy || document.hidden)) return;
    // Slow automatic probes must time out before another starts. A manual
    // probe supersedes them and invalidates the former run on failure.
    return reads.start(statusTask, {
      success(status) {
        setSnapshot(status);
        setAvailable(true);
        enabled.current = true;
        try {window.localStorage.setItem(remembered, 'yes');} catch { /* optional */ }
      },
      failure() { setAvailable(false); },
    }, manual ? 'latest' : 'exclusive');
  }, [reads]);
  const binding = snapshot?.binding;
  const own = !!binding && binding.project === project;
  const matches = own && available && !dirty && binding.key === saved?.key && binding.revision === saved?.revision;
  const run = matches ? binding.run : undefined;

  useLayoutEffect(() => {
    if (project) return bindDesktop(run);
  }, [project, run]);

  useEffect(() => {
    setPending(undefined);
    setProbing(false);
    setSnapshot(undefined);
    setCatalog(undefined);
    setAvailable(undefined);
    if (!project) return;
    enabled.current = wasConnected();
    const refresh = () => { void check(); };
    const stop = lifetime(Effect.gen(function*() {
      yield* listen(window, 'focus', refresh);
      yield* listen(document, 'visibilitychange', refresh);
      yield* poll(Effect.sync(refresh), 1800);
    }));
    return () => {
      stop();
      connection.cancel();
      commands.cancel();
      reads.cancel();
      job.current = undefined;
      enabled.current = false;
    };
  }, [project, check, commands, reads, connection]);

  useEffect(() => {
    if (!run) return;
    return observe(desktopCatalog(run), {
      success: data => setCatalog({run, data}),
      failure: () => notify('无法读取本机机器人定义，请重新连接。','warning'),
    });
  }, [run, notify]);

  const probe = fromPromise(async () => {
    const status = await check(true);
    if (!status) throw new DesktopOffline();
    return status;
  });

  async function connect() {
    if (connection.busy || commands.busy) return;
    setProbing(true);
    await connection.start(probe, {
      success: () => { setDialog(false); notify('已连接本机 Webots 服务。', 'success'); },
      failure: () => setDialog(true),
      settled: () => setProbing(false),
    });
  }

  const verify = Effect.flatMap(probe, status => run && status.binding?.run === run
    ? Effect.succeed(run) : Effect.fail(Error('本机仿真已切换，请核对当前场景。')));
  const checkRuntime = () => execute(Effect.asVoid(verify));

  async function action(type: Job, task: Effect.Effect<void, Error>) {
    const stopping = type === 'stopping' && job.current === 'starting';
    if (commands.busy && !stopping) return;
    job.current = type;
    setPending(type);
    await commands.start(task, {
      failure(error) {
        if (error instanceof DesktopOffline) setDialog(true);
        else notify(error.message || '本机仿真操作失败', 'error');
      },
      settled() {
        job.current = undefined;
        setPending(undefined);
        if (enabled.current) void check(true);
      },
    }, stopping ? 'latest' : 'exclusive');
  }

  const start = (prepare: () => Promise<SceneDocument | undefined>) => action('starting', Effect.gen(function*() {
    if (!project) return;
    const fresh = yield* probe;
    if (fresh.binding) {
      if (own && binding.run === fresh.binding.run && snapshot?.scene.phase === 'failed' && fresh.scene.phase === 'failed') {
        yield* end(binding.run);
      } else {
        return yield* Effect.fail(Error('本机已有仿真，请在项目「' + fresh.binding.project + '」停止后再启动。'));
      }
    }
    const doc = yield* fromPromise(prepare);
    if (!doc) return;
    const op = yield* startTask(project, doc);
    yield* probe;
    yield* waitForDesktop(op.id, op);
    notify('本机 Webots 已启动。', 'success');
  }));
  const stop = () => action('stopping', Effect.gen(function*() {
    if (!own) return yield* Effect.fail(Error('此项目没有运行中的本机仿真。'));
    yield* end(binding.run);
    notify('本机 Webots 已停止。', 'success');
  }));
  const program = (path: string, label: string) => action('program', Effect.gen(function*() {
    const id = yield* verify;
    const op = yield* desktopProgram(id, path);
    yield* waitForDesktop(id, op);
    notify(label + '：完成', 'success');
  }));
  return {
    snapshot, available, own, run, pending, connect, probing, dialog, setDialog, start, stop, program, checkRuntime,
    catalog: run && catalog?.run === run ? catalog.data : undefined,
  };
}
