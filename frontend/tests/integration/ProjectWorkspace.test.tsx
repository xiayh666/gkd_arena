import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {useEffect,useState} from 'react';
import ProjectWorkspace from '@/projects/ProjectWorkspace';
import {Notifications} from '@/ui/notifications';
import type {Status} from '@/api';
const state=vi.hoisted(()=>({mounts:0,disabled:true}));
vi.mock('@/projects/ProjectEditor',()=>({default:(props:any)=>{state.disabled=props.disabled;useEffect(()=>{state.mounts++},[]);return <canvas data-testid="scene-canvas"/>;}}));
function Harness({phase='configured'}:{phase?:string}={}){const [selected,setSelected]=useState(false);return <Notifications><ProjectWorkspace selected={selected} projectId="demo" available scene={{id:'demo',phase} as Status['scene']} catalog={null} disabled={false} operate={async()=>{}} onOpen={()=>setSelected(true)} onBack={()=>setSelected(false)} navigation={<nav/>} expanded={!selected} busy={false}/><output>{selected?'editor':'directory'}</output></Notifications>}
afterEach(()=>{cleanup();state.mounts=0;});
test.each(['configured','running','stopped','failed'])('project cards omit the active scene phase %s',phase=>{
 render(<Harness phase={phase}/>);
 const card=screen.getByRole('button',{name:'demo'});
 expect(card).toHaveTextContent(/^demo$/);
 expect(card.querySelector('.MuiChip-root')).toBeNull();
});

test('opens a project before any simulation preview finishes',async()=>{
 render(<Harness/>);
 expect(screen.queryByRole('button',{name:'实车'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'demo'}));
 expect(screen.getByText('editor')).toBeInTheDocument();
 expect(await screen.findByTestId('scene-canvas')).toBeVisible();
 expect(state.disabled).toBe(false);
 expect(state.mounts).toBe(1);
});

test('opening a different project never replaces the loaded simulation',()=>{
 const open=vi.fn();
 render(<Notifications><ProjectWorkspace selected={false} projectId="infantry" projects={[{id:'heavy'},{id:'infantry'}]} available scene={{id:'ordinary',phase:'stopped'} as Status['scene']} catalog={null} disabled={false} operate={async()=>{}} onOpen={open} onBack={()=>{}} navigation={<nav/>} expanded busy={false}/></Notifications>);
 fireEvent.click(screen.getByRole('button',{name:'heavy'}));expect(open).toHaveBeenCalledExactlyOnceWith('heavy');expect(screen.getByRole('button',{name:'infantry'})).toBeInTheDocument();expect(screen.queryByTestId('scene-canvas')).not.toBeInTheDocument();
});
