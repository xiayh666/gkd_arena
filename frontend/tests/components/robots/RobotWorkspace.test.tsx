import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '../../fixtures/render';
import {useState,useEffect} from 'react';
import RobotWorkspace from '@/robots/RobotWorkspace';
import {Notifications} from '@/ui/notifications';
import type {Definition} from '@/api';
const state=vi.hoisted(()=>({ready:null as null|(()=>void),fail:null as null|((message:string)=>void),mounts:0}));
vi.mock('@/robots/RobotDetails',()=>({default:(props:any)=>{state.ready=props.onModelReady;state.fail=props.onModelError;useEffect(()=>{state.mounts++},[]);return <canvas data-testid="prepared-canvas"/>;}}));
const definition={definition_id:'infantry',version:'1',programs:[],motors:[],imus:[],remotes:[],can_buses:[],serial_ports:[]} as unknown as Definition;
function Harness(){const [selected,select]=useState<string|null>(null);return <Notifications><RobotWorkspace robots={[definition]} models={[]} selected={selected} onOpen={select} onBack={()=>select(null)} onRefresh={()=>{}} category="component" onCategoryChange={()=>{}} navigation={<nav/>} expanded={!selected} connected busy={false}/><output>{selected||'directory'}</output></Notifications>}
afterEach(()=>{cleanup();state.ready=null;state.fail=null;state.mounts=0;});
// 卡片等待实际renderer就绪才进入，详情揭示复用准备中的同一个组件。
test('waits on card and reuses the mounted renderer on entry',async()=>{
 render(<Harness/>);fireEvent.click(screen.getByRole('button',{name:/infantry/}));
 expect(screen.getByRole('progressbar',{name:'正在加载 infantry'})).toBeVisible();expect(screen.getByText('directory')).toBeInTheDocument();
 const canvas=await screen.findByTestId('prepared-canvas');expect(canvas).not.toBeVisible();
 state.ready!();await waitFor(()=>expect(screen.getByText('infantry:1')).toBeInTheDocument());
 expect(screen.getByTestId('prepared-canvas')).toBe(canvas);expect(canvas).toBeVisible();expect(state.mounts).toBe(1);expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
});
// 准备失败停留卡片，退出加载状态并允许重试。
test('keeps directory available after a model error',async()=>{
 render(<Harness/>);fireEvent.click(screen.getByRole('button',{name:/infantry/}));await screen.findByTestId('prepared-canvas');state.fail!('资源不可用');
 await waitFor(()=>expect(screen.queryByRole('progressbar')).not.toBeInTheDocument());expect(screen.getByText('directory')).toBeInTheDocument();expect(await screen.findByText(/机器人加载失败：资源不可用/)).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:/infantry/}));expect(screen.getByRole('progressbar')).toBeVisible();
});

test.each(['button','context'] as const)('robot card %s opens management without opening the editor',trigger=>{
 render(<Harness/>);
 const manage=screen.getByRole('button',{name:'管理机器人'});
 expect(manage).toHaveAttribute('aria-description','infantry:1');
 if (trigger==='button') fireEvent.click(manage);
 else fireEvent.contextMenu(screen.getByRole('button',{name:/infantry/}));
 expect(screen.getAllByRole('menuitem')).toHaveLength(2);
 expect(screen.getByRole('menuitem',{name:'复制为新机器人'})).toBeInTheDocument();
 expect(screen.getByRole('menuitem',{name:'删除机器人'})).toBeInTheDocument();
 expect(screen.queryByRole('menuitem',{name:'新建机器人'})).toBeNull();
 expect(screen.queryByTestId('prepared-canvas')).toBeNull();
});

test('the robot directory background offers only blank creation',()=>{
 const {container}=render(<Harness/>);
 fireEvent.contextMenu(container.querySelector('.card-grid')!);
 expect(screen.getAllByRole('menuitem')).toHaveLength(1);
 expect(screen.getByRole('menuitem',{name:'新建机器人'})).toBeInTheDocument();
});
