import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {useEffect,useState} from 'react';
import ProjectWorkspace from './ProjectWorkspace';
import {Notifications} from './notifications';
import type {Status} from './api';
const state=vi.hoisted(()=>({ready:null as null|(()=>void),mounts:0,disabled:true}));
vi.mock('./ProjectEditor',()=>({default:(props:any)=>{state.ready=props.onReady;state.disabled=props.disabled;useEffect(()=>{state.mounts++},[]);return <canvas data-testid="scene-canvas"/>;}}));
function Harness(){const [selected,setSelected]=useState(false);return <Notifications><ProjectWorkspace selected={selected} projectId="demo" sceneCount={1} available scene={{id:'demo',phase:'configured'} as Status['scene']} catalog={null} disabled={false} operate={async()=>{}} runtimePanel={()=>null} onOpen={()=>setSelected(true)} onBack={()=>setSelected(false)} navigation={<nav/>} expanded={!selected} busy={false}/><output>{selected?'editor':'directory'}</output></Notifications>}
afterEach(()=>{cleanup();state.ready=null;state.mounts=0;});
// 项目目录等待场景资源和首帧，在进入编辑器时保留已有画布。
test('prepares project on card and reveals the same editor',async()=>{
 render(<Harness/>);fireEvent.click(screen.getByRole('button',{name:/demo/}));expect(screen.getByRole('progressbar',{name:'正在加载项目 demo'})).toBeVisible();expect(screen.getByText('directory')).toBeInTheDocument();
 const canvas=screen.getByTestId('scene-canvas');expect(state.disabled).toBe(true);expect(canvas).not.toBeVisible();state.ready!();await waitFor(()=>expect(screen.getByText('editor')).toBeInTheDocument());expect(screen.getByTestId('scene-canvas')).toBe(canvas);expect(canvas).toBeVisible();expect(state.disabled).toBe(false);expect(state.mounts).toBe(1);expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
});

// Each saved project has its own entry; another project's card requests a project switch.
test('shows separate heavy and infantry project entries',()=>{
 const select=vi.fn(async()=>{});
 render(<Notifications><ProjectWorkspace selected={false} projectId="infantry" projects={[{id:'heavy'},{id:'infantry'}]} onSelectProject={select} sceneCount={3} available scene={{id:'ordinary',phase:'stopped'} as Status['scene']} catalog={null} disabled={false} operate={async()=>{}} runtimePanel={()=>null} onOpen={()=>{}} onBack={()=>{}} navigation={<nav/>} expanded busy={false}/></Notifications>);
 fireEvent.click(screen.getByRole('button',{name:'heavy'}));expect(select).toHaveBeenCalledExactlyOnceWith('heavy');expect(screen.getByRole('button',{name:/infantry/})).toBeInTheDocument();expect(screen.queryByTestId('scene-canvas')).not.toBeInTheDocument();
});
