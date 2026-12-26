import * as Effect from 'effect/Effect';
import {lifetime, listen} from '../core/lifetime';
import {attempt, fromPromise} from '../core/tasks';
import {useTaskSlot} from '../ui/useTaskSlot';
import {useLayoutEffect, useReducer, useRef, useState} from 'react';
import type {Catalog, SceneDocument, SceneDraft, Status, Workspace} from '../api';
import {useNotifications} from '../ui/notifications';
import {browserWorker,ProjectModules} from './engine';
import {browserDocument, BrowserSimulation} from './runtime';

type Editor = {draft:SceneDraft|null; saved:SceneDocument|null; workspace:Workspace|null};

export function useBrowserSimulation(editor:Editor,catalog:Catalog|null,enabled:boolean) {
  const [session,setSession] = useState<BrowserSimulation>();
  const active = useRef<BrowserSimulation>();
  const idle = useRef<Worker>();
  const modules = useRef<ProjectModules>();
  const project = ()=>modules.current ??= new ProjectModules();
  const notify = useNotifications();
  const [,update] = useReducer(n=>n+1,0);
  const {draft,saved,workspace} = editor;
  const control = useTaskSlot();
  const stop = ()=>{
    control.cancel();
    active.current?.close();
    active.current=undefined;
    setSession(undefined);
  };
  // Never mutate or persist the source pose while the worker is running.
  // A replacement document or a different project retires the entire run.
  useLayoutEffect(()=>{
    setSession(undefined);
    return () => {
      control.cancel();
      active.current?.close();
      active.current = undefined;
    };
  }, [enabled, draft, workspace?.id, saved?.key, control]);

  useLayoutEffect(() => {
    if (!enabled) return;
    const close = () => {
      modules.current?.close();
      modules.current = undefined;
    };
    return lifetime(Effect.gen(function*() {
      yield* Effect.addFinalizer(() => Effect.sync(close));
      yield* listen(window, 'pagehide', close);
    }));
  }, [enabled, workspace?.id]);

  useLayoutEffect(() => {
    if (!enabled || session || !browserWorker || typeof Worker === 'undefined') return;
    const discard = () => {
      idle.current?.terminate();
      idle.current = undefined;
    };
    const prepare = () => {
      if (idle.current || active.current) return;
      try {
        const worker = idle.current = project().createWorker();
        const retire = () => { if (idle.current === worker) discard(); };
        worker.onerror = event => { event.preventDefault(); retire(); };
        worker.onmessageerror = retire;
        worker.onmessage = ({data}) => { if (data.type === 'error') retire(); };
      } catch { discard(); } // Optional preload, an explicit start may try again.
    };
    return lifetime(Effect.gen(function*() {
      // takeWorker transfers ownership to BrowserSimulation before this scope closes.
      yield* Effect.addFinalizer(() => Effect.sync(discard));
      yield* listen(window, 'pagehide', discard);
      yield* listen(window, 'pageshow', prepare);
      yield* Effect.yieldNow;
      prepare();
    }));
  }, [enabled, session, workspace?.id]);

  useLayoutEffect(() => {
    if (!enabled || session || !browserWorker || !saved || !draft || !workspace || !catalog) return;
    const prepare = attempt(() => {
      if (!idle.current) return;
      const input = browserDocument({...saved, document:draft}, workspace, catalog);
      idle.current.postMessage({type:'prepare', document:input.document});
      if (input.document.robots.some(robot => robot.lidar && robot.programs.includes('navigation')))
        project().prepareNavigation();
    });
    return Effect.runCallback(Effect.ignore(Effect.delay(prepare, 80)));
  }, [enabled, session, saved, draft, workspace, catalog]);
  const takeWorker = ()=>{
    const worker = idle.current ?? project().createWorker();
    idle.current=undefined;
    return worker;
  };
  const start = ()=>{
    if (!enabled || !draft || !workspace || !saved || !catalog || !browserWorker) return;
    if (active.current && !active.current.closed) return;
    try {
      const input = browserDocument({...saved,document:draft},workspace,catalog);
      const simulation = new BrowserSimulation(takeWorker,input,()=>{
        if (active.current===simulation) update();
      },message=>notify(message,'error'));
      active.current = simulation;
      setSession(simulation);
      if (input.document.robots.some(robot=>robot.programs.includes('observer')))
        notify('浏览器使用内置 CAN 采集，可在调试面板查看报文。');
      return true;
    } catch(e) {
      notify(e instanceof Error?e.message:'浏览器仿真无法启动。','error');
    }
  };
  const run = active.current===session ? session : undefined;
  const scene:Status['scene'] = run?.scene ?? {
    id:draft?.id??'', phase:'stopped', robots:[], physics_running:false, competition_enabled:false,
  };
  const program = async(path:string,label:string)=>{
    if (!run || run.closed) return;
    await control.start(fromPromise(() => run.program(path)), {
      success: () => { if (active.current === run) notify(label + '完成', 'success'); },
      failure: error => { if (active.current === run) notify(error.message || '电控操作失败', 'error'); },
    });
  };
  return {session:run, scene, start, stop, program, locked:!!run&&!run.closed};
}
