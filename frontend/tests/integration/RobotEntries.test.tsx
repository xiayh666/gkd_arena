import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {useState} from 'react';
import RobotDetails from '@/robots/RobotDetails';
import {Notifications} from '@/ui/notifications';
import type {Definition,RobotVariant} from '@/api';
vi.mock('@/robots/RobotModel',()=>({default:()=> <div>模型</div>}));
const visual={url:'/fixture.glb',poster:'',up_axis:'Z',triangles:1,nodes:['chassis'],part_meshes:{chassis:['BODY']}};
const definition:Definition={definition_id:'fixture',version:'1',instance_id:'r',visual,motors:[],imus:[],remotes:[],programs:[],can_buses:[],serial_ports:[]};
const initial:RobotVariant={id:'custom',revision:'r1',prototype:'Custom.proto',visual,spec:{name:'可编辑',colors:{chassis:'#111111'},motors:{}}};
function Harness(){const [category,setCategory]=useState('component');return <RobotDetails definition={definition} category={category} onCategoryChange={setCategory}/>;}
afterEach(()=>{cleanup();vi.restoreAllMocks();});
// 新建组件与外观均内联命名、自动保存，并显示网格已被其他条目包含。
test('creates entries inline and exposes shared mesh ownership',async()=>{
 const storage=new Map([['definitions/fixture%3A1/variants.selected','custom']]);Object.defineProperty(window,'localStorage',{configurable:true,value:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)}});
 let current=initial;
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{if(options?.method==='PUT'){current={...current,revision:'r2',spec:JSON.parse(String(options.body)).spec};return new Response(JSON.stringify(current));}return new Response(JSON.stringify([current]));});
 render(<Notifications><Harness/></Notifications>);await waitFor(()=>expect(screen.getByLabelText('PROTO')).toBeEnabled());
 fireEvent.contextMenu(screen.getByLabelText('机器人模块'));fireEvent.click(await screen.findByRole('menuitem',{name:'新建组件'}));
 fireEvent.change(await screen.findByLabelText('组件名称'),{target:{value:'摄像头支架'}});fireEvent.click(screen.getByRole('button',{name:'创建'}));
 await screen.findByRole('treeitem',{name:'自定义组件 摄像头支架'});fireEvent.click(screen.getByRole('checkbox',{name:'BODY'}));
 expect(await screen.findByText('也包含于：底盘')).toBeInTheDocument();
 await waitFor(()=>expect(Object.values(current.spec.entries||{}).some(e=>e.name==='摄像头支架')).toBe(true));
 fireEvent.click(screen.getByRole('tab',{name:/^外观$/}));
 fireEvent.contextMenu(screen.getByLabelText('机器人模块'));fireEvent.click(await screen.findByRole('menuitem',{name:'新建外观'}));
 fireEvent.change(await screen.findByLabelText('外观名称'),{target:{value:'装饰件'}});fireEvent.keyDown(screen.getByLabelText('外观名称'),{key:'Enter'});
 await screen.findByRole('treeitem',{name:'外观 装饰件'});fireEvent.click(screen.getByRole('checkbox',{name:'BODY'}));
 expect(await screen.findByText(/也包含于：.*摄像头支架/)).toBeInTheDocument();
 await waitFor(()=>expect(Object.values(current.spec.entries||{}).some(e=>e.name==='装饰件')).toBe(true));
 const entries=Object.entries(current.spec.entries!);for(const [id] of entries)expect(current.spec.parts?.[id]).toEqual(['BODY']);
 expect(fetcher.mock.calls.some(([,o])=>o?.method==='PUT')).toBe(true);expect(screen.queryByRole('button',{name:'保存'})).not.toBeInTheDocument();
});

test('deletes original components in editable PROTO and persists after remount',async()=>{
 const original={...definition,motors:[{name:'drive',model:'DJI_M3508',bus:'can0',id:1,joint:'wheel'}],can_buses:['can0'],visual:{...visual,nodes:['chassis','vision_camera','dji_video_transmitter']}};
 let current:RobotVariant={...initial,visual:original.visual,spec:{...initial.spec,motors:{drive:'DJI_M3508'},parts:{'motor:drive':['BODY'],'camera:vision_camera':['BODY']}}};
 const storage=new Map([['definitions/fixture%3A1/variants.selected','custom']]);Object.defineProperty(window,'localStorage',{configurable:true,value:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)}});
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{if(options?.method==='PUT'){current={...current,revision:'r2',spec:JSON.parse(String(options.body)).spec};}return new Response(JSON.stringify(options?.method==='PUT'?current:[current]));});
 const view=render(<Notifications><RobotDetails definition={original}/></Notifications>);
 fireEvent.contextMenu(await screen.findByRole('treeitem',{name:'电机 drive'}));
 fireEvent.click(await screen.findByRole('menuitem',{name:'重命名'}));
 const nameInput=await screen.findByLabelText('组件名称');fireEvent.change(nameInput,{target:{value:'主驱动'}});fireEvent.keyDown(nameInput,{key:'Enter'});
 await screen.findByRole('treeitem',{name:'电机 主驱动'});
 await waitFor(()=>expect(current.spec.component_names?.['motor:drive']).toBe('主驱动'));
 expect(current.spec.motors.drive).toBe('DJI_M3508');

 for(const name of ['电机 主驱动','相机 相机','图传 图传']){
  fireEvent.contextMenu(await screen.findByRole('treeitem',{name}));
  const remove=await screen.findByRole('menuitem',{name:'删除条目'});expect(remove).toBeEnabled();fireEvent.click(remove);
  await waitFor(()=>expect(screen.queryByRole('treeitem',{name})).not.toBeInTheDocument());
 }
 await waitFor(()=>expect(current.spec.removed_components).toEqual(['motor:drive','camera:vision_camera','video:dji_video_transmitter']));
 expect(current.spec.parts).toEqual({});expect(current.spec.component_names).toEqual({});
 expect(original.motors).toHaveLength(1);
 view.unmount();render(<Notifications><RobotDetails definition={original}/></Notifications>);
 await waitFor(()=>expect(screen.getByLabelText('PROTO')).toBeEnabled());
 expect(screen.queryByRole('treeitem',{name:'电机 drive'})).not.toBeInTheDocument();
 expect(screen.queryByRole('treeitem',{name:'相机 相机'})).not.toBeInTheDocument();
});
