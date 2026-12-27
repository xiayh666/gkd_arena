import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '../../fixtures/render';
import {useState} from 'react';
vi.mock('@/robots/RobotModel',()=>({default:()=> <div>模型</div>}));
import RobotDetails,{robotModules} from '@/robots/RobotDetails';
import type {Definition, RobotVariant} from '@/api';
import builtins from '../../../../crates/arena-devices/src/models.json';
const definition:Definition={instance_id:'a',definition_id:'robot',version:'1',can_buses:['can0','can1'],serial_ports:['tty0'],motors:[{name:'yaw',bus:'can0',model:'motor',id:1,joint:'yaw'}],imus:[{name:'imu',serial_port:'tty0'}],remotes:[],programs:[{id:'control',depends_on:['driver'],critical:true},{id:'driver',depends_on:[],critical:true}]};
function Harness(){const [category,setCategory]=useState('component');return <><button onClick={()=>setCategory('program')}>程序分类</button><RobotDetails definition={definition} category={category} onCategoryChange={setCategory}/></>}
afterEach(()=>{cleanup();vi.restoreAllMocks();});

test('the base drive is read-only. A copied assembly can override and restore one motor without changing its feedback', async () => {
 const model=builtins.find(m=>m.name==='DM_J4310')!;
 const robot:Definition={...definition,definition_id:'damiao-test',motors:[
  {...definition.motors[0],model:model.name,drive:{control_mode:'mit'},feedback:{master_id:17,velocity_range_rad_s:45}},
 ]};
 const base:RobotVariant={id:'default',revision:'base',visual:null,prototype:'base.proto',
  spec:{name:'默认装配',colors:{},motors:{yaw:model.name}}};
 let custom={...base,id:'tuned',revision:'r1',spec:{...base.spec,name:'调试装配'}};
 const writes:RobotVariant['spec'][]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async (url,options)=>{
  if(options?.method==='PUT'){
   const body=JSON.parse(String(options.body));
   writes.push(body.spec);
   custom={...custom,spec:body.spec,revision:'r'+(writes.length+1)};
   return Response.json(custom);
  }
  if(String(url).endsWith('/variants'))return Response.json([base,custom]);
  return Response.json([]);
 });
 render(<RobotDetails definition={robot} deviceModels={[model]}/>);
 const selector=screen.getByLabelText('PROTO');
 await waitFor(()=>expect(selector).toBeEnabled());
 fireEvent.click(screen.getByRole('treeitem',{name:'电机 yaw'}));
 const mode=()=>screen.getByRole('combobox',{name:'指令模式'});
 expect(mode()).toHaveTextContent('MIT');
 expect(mode()).toHaveAttribute('aria-disabled','true');
 expect(screen.getByText(/默认装配只读/)).toBeVisible();
 expect(screen.getByText('协议量程')).toBeVisible();
 expect(screen.getByText(/实际输出受电机机械性能限制/)).toBeVisible();
 expect(screen.getByText('±45 rad/s')).toBeVisible();
 expect(screen.queryByText('velocity')).toBeNull();
 fireEvent.click(selector);
 fireEvent.click(await screen.findByRole('button',{name:'调试装配'}));
 fireEvent.keyDown(screen.getByRole('dialog',{name:'PROTO 管理'}),{key:'Escape'});
 await waitFor(()=>expect(screen.queryByRole('dialog',{name:'PROTO 管理'})).toBeNull());
 fireEvent.mouseDown(mode());
 fireEvent.click(await screen.findByRole('option',{name:'位置速度'}));
 fireEvent.click(await screen.findByRole('button',{name:/仿真伺服参数/}));
 const integral=await screen.findByLabelText(/位置环 Ki/);
 fireEvent.change(integral,{target:{value:'-1'}});
 expect(screen.getByText('待修正')).toBeVisible();
 fireEvent.change(integral,{target:{value:'0'}});
 await waitFor(()=>expect(writes.at(-1)?.motor_drives).toEqual({
  yaw:{control_mode:'position_velocity',servo:{position_ki:0}},
 }),{timeout:3000});
 fireEvent.click(screen.getByRole('button',{name:'恢复装配设置'}));
 expect(mode()).toHaveTextContent('MIT');
 await waitFor(()=>expect(writes.at(-1)?.motor_drives).toBeUndefined(),{timeout:3000});
 expect(screen.getByText('±45 rad/s')).toBeVisible();
 expect(robot.motors[0].drive).toEqual({control_mode:'mit'});
});
// 跨分类跳转必须保留目标选择，接口返回只显示实际连接组件。
test('follows motor bus and serial connections across categories',()=>{
 render(<Harness/>);
 fireEvent.click(screen.getByRole('treeitem',{name:'电机 yaw'}));
 fireEvent.click(screen.getByRole('button',{name:'can0'}));
 const panel=screen.getByRole('region',{name:'接口配置'});
 expect(within(panel).getByRole('heading',{name:'can0'})).toBeInTheDocument();
 fireEvent.click(within(panel).getByRole('button',{name:'查看组件 yaw'}));
 expect(within(screen.getByRole('region',{name:'模块配置'})).getByRole('heading',{name:'yaw'})).toBeInTheDocument();
 fireEvent.click(screen.getByRole('treeitem',{name:'IMU imu'}));
 fireEvent.click(screen.getByRole('button',{name:'tty0'}));
 expect(within(screen.getByRole('region',{name:'接口配置'})).getByRole('heading',{name:'tty0'})).toBeInTheDocument();
 expect(within(screen.getByRole('region',{name:'接口配置'})).getByRole('button',{name:'查看组件 imu'})).toBeInTheDocument();
});
// 程序依赖与反向依赖均使用定义中的真实关系。
test('navigates program dependencies in both directions',()=>{
 render(<Harness/>);fireEvent.click(screen.getByRole('button',{name:'程序分类'}));
 fireEvent.click(screen.getByRole('treeitem',{name:'程序 control'}));
 fireEvent.click(screen.getByRole('button',{name:'driver'}));
 expect(screen.getByRole('heading',{name:'driver'})).toBeInTheDocument();
 expect(screen.getByText('被以下程序依赖')).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'control'}));
 expect(screen.getByRole('heading',{name:'control'})).toBeInTheDocument();
});
test('places view controls after the robot name and PROTO, hiding camera actions without a model',()=>{
 render(<RobotDetails definition={definition} onBack={()=>{}} onCategoryChange={()=>{}}/>);
 const header=within(screen.getByLabelText('机器人编辑器顶栏'));
 const controls=[
  header.getByRole('button',{name:'返回机器人'}),
  header.getByRole('heading',{name:'robot'}),
  header.getByRole('button',{name:'PROTO'}),
  header.getByRole('button',{name:'视图'}),
  header.getByRole('tablist',{name:'机器人模块分类'}),
 ];
 for (const [index,control] of controls.slice(1).entries()) {
  expect(controls[index].compareDocumentPosition(control)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 }
 fireEvent.click(header.getByRole('button',{name:'视图'}));
 expect(screen.queryByRole('menuitem',{name:'重置视角'})).toBeNull();
 fireEvent.click(screen.getByRole('menuitem',{name:'恢复默认布局'}));
 expect(screen.getByRole('region',{name:'模块配置'})).toBeInTheDocument();
});

test('offers camera reset when the definition has a visual model',()=>{
 const visual={url:'/model.glb',poster:'',triangles:0,up_axis:'Z',nodes:[]};
 render(<RobotDetails definition={{...definition,visual}}/>);
 fireEvent.click(screen.getByRole('button',{name:'视图'}));
 expect(screen.getByRole('menuitem',{name:'重置视角'})).toBeVisible();
 expect(screen.getByRole('menuitem',{name:'恢复默认布局'})).toBeVisible();
});

// 模型已声明的相机和图传必须进入组件列表，不能只在外观中出现。
test('includes camera and video transmitter model components',()=>{
 const visual={url:'/model.glb',poster:'',triangles:0,up_axis:'Z',nodes:['vision_camera','dji_video_transmitter'],part_meshes:{vision_camera:['CAMERA_VISUAL'],dji_video_transmitter:['VIDEO_VISUAL']}};
 const d={...definition,visual};
 expect(robotModules(d).filter(m=>m.id.startsWith('camera:')||m.id.startsWith('video:')).map(m=>m.name)).toEqual(['相机','图传']);
 render(<RobotDetails definition={d}/>);
 fireEvent.click(screen.getByRole('treeitem',{name:'相机 相机'}));
 expect(screen.getByRole('checkbox',{name:'CAMERA_VISUAL'})).toBeChecked();
 fireEvent.click(screen.getByRole('treeitem',{name:'图传 图传'}));
 expect(screen.getByRole('checkbox',{name:'VIDEO_VISUAL'})).toBeChecked();
});

// 同一组件再次点选取消高亮，详情退出及保留渲染期间不残留选择。
test('toggles component selection and clears it before leaving',()=>{
 const back=vi.fn();const view=render(<RobotDetails definition={definition} onBack={back}/>);
 const component=screen.getByRole('treeitem',{name:'电机 yaw'});
 fireEvent.click(component);expect(component).toHaveAttribute('aria-selected','true');
 fireEvent.click(component);expect(component).not.toHaveAttribute('aria-selected','true');
 fireEvent.click(component);fireEvent.click(screen.getByRole('button',{name:'返回机器人'}));
 expect(back).toHaveBeenCalledOnce();expect(component).not.toHaveAttribute('aria-selected','true');
 fireEvent.click(component);view.rerender(<RobotDetails definition={definition} onBack={back} active={false}/>);
 expect(component).not.toHaveAttribute('aria-selected','true');
});

test('Heavy head appears as one selectable assembly in the robot component view',()=>{
 const visual={url:'/heavy.glb',poster:'',triangles:10,up_axis:'Z',nodes:['detached_head'],part_meshes:{detached_head:['cone','camera']}} as NonNullable<Definition['visual']>;
 render(<RobotDetails definition={{...definition,definition_id:'heavy',visual}}/>);
 const head=screen.getByRole('treeitem',{name:'可拆组件 头部'});
 fireEvent.click(head);
 expect(head).toHaveAttribute('aria-selected','true');
 expect(screen.getByText('双臂电磁吸附')).toBeVisible();
});

test('Heavy appearance lists the model parts even before a variant supplies colors',()=>{
 const visual={url:'/heavy.glb',poster:'',triangles:10,up_axis:'Z',nodes:['detached_head','chassis','arm_right_elbow'],part_meshes:{detached_head:['cone','camera']}} as NonNullable<Definition['visual']>;
 render(<RobotDetails category="appearance" definition={{...definition,definition_id:'heavy',visual}}/>);
 expect(screen.getByRole('treeitem',{name:'外观 底盘'})).toBeVisible();
 expect(screen.getByRole('treeitem',{name:'外观 右肘'})).toBeVisible();
 fireEvent.click(screen.getByRole('treeitem',{name:'外观 头部'}));
 expect(screen.getByLabelText('颜色')).toHaveValue('#17191d');
 expect(screen.getByLabelText('颜色')).toBeDisabled();
});

test('a passive model hinge is visible without a motor',()=>{
 const visual={url:'',poster:'',triangles:0,up_axis:'Z',nodes:[],hinges:[
  {name:'idler',axis:[0,1,0],anchor:[0,0,0],passive:true,min_stop:null,max_stop:null},
 ]};
 const modules=robotModules({...definition,visual});
 expect(modules.find(m=>m.id==='bearing:idler')?.values.转轴).toBe('0, 1, 0');
 expect(modules.filter(m=>m.kind==='电机')).toHaveLength(1);
});

test('configures the onboard NUC as a component without adding a separate category',()=>{
 render(<Harness/>);
 expect(screen.queryByRole('tab',{name:'设备'})).toBeNull();
 const panel=within(screen.getByRole('region',{name:'模块配置'}));
 expect(panel.queryByRole('combobox',{name:'绑定设备'})).toBeNull();
 const slot=screen.getByRole('treeitem',{name:'计算设备 车载 NUC'});
 fireEvent.click(slot);
 expect(slot).toHaveAttribute('aria-selected','true');
 expect(panel.getByRole('heading',{name:'车载 NUC'})).toBeInTheDocument();
 expect(panel.getByRole('combobox',{name:'绑定设备'})).toBeInTheDocument();
 expect(panel.getByRole('button',{name:'添加 NUC'})).toBeInTheDocument();
 expect(panel.queryByText('包含的模型部件')).toBeNull();
 fireEvent.click(screen.getByRole('treeitem',{name:'电机 yaw'}));
 expect(panel.queryByRole('combobox',{name:'绑定设备'})).toBeNull();
 fireEvent.click(screen.getByRole('tab',{name:'外观'}));
 expect(screen.queryByRole('treeitem',{name:'计算设备 车载 NUC'})).toBeNull();
});
