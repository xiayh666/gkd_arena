import {useLayoutEffect, useReducer, useRef, useState} from 'react';
import type {Catalog, SceneDocument, SceneDraft, Status, Workspace} from '../api';
import {useNotifications} from '../notifications';
import {browserWorker} from './engine';
import {browserDocument, BrowserSimulation} from './runtime';

type Editor = {draft:SceneDraft|null; saved:SceneDocument|null; workspace:Workspace|null};

export function useBrowserSimulation(editor:Editor,catalog:Catalog|null) {
  const [session,setSession] = useState<BrowserSimulation>();
  const active = useRef<BrowserSimulation>();
  const notify = useNotifications();
  const [,update] = useReducer(n=>n+1,0);
  const {draft,saved,workspace} = editor;
  const stop = ()=>{
    active.current?.close();
    active.current=undefined;
    setSession(undefined);
  };
  // Never mutate or persist the source pose while the worker is running.
  // A replacement document or a different project retires the entire run.
  useLayoutEffect(()=>{
    if (active.current) stop();
    return ()=>{
      active.current?.close();
      active.current=undefined;
    };
  },[draft,workspace?.id,saved?.key]);
  const start = ()=>{
    if (!draft || !workspace || !saved || !catalog || !browserWorker) return;
    if (active.current && !active.current.closed) return;
    try {
      const input = browserDocument({...saved,document:draft},workspace,catalog);
      const simulation = new BrowserSimulation(browserWorker,input,()=>{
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
    try {
      await run.program(path);
      if (active.current===run) notify(label+'完成','success');
    } catch(e) {
      if (active.current===run) notify(e instanceof Error?e.message:'电控操作失败','error');
    }
  };
  return {session:run, scene, start, stop, program, locked:!!run&&!run.closed};
}
