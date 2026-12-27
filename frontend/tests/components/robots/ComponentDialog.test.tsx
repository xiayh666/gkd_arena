import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import ComponentDialog,{ComponentFields} from '@/robots/ComponentDialog';
import type {ComponentEntry,Definition,DeviceModel} from '@/api';
import builtins from '../../../../crates/arena-devices/src/models.json';
const definition={definition_id:'fixture',can_buses:['can0'],joints:['wheel'],motors:[]} as unknown as Definition;
const models=[{name:'DJI_M3508'},{name:'DJI_M2006'}] as DeviceModel[];
afterEach(cleanup);
// 新建相机按实际类型返回配置，而非直接生成普通组件条目。
test('creates a camera through the typed creation dialog',()=>{
 const create=vi.fn();render(<ComponentDialog definition={definition} models={models} names={[]} onClose={()=>{}} onCreate={create}/>);
 fireEvent.change(screen.getByLabelText('组件名称'),{target:{value:'前视相机'}});
 fireEvent.click(screen.getByRole('tab',{name:'相机'}));
 fireEvent.change(screen.getByLabelText('型号'),{target:{value:'camera-a'}});fireEvent.click(screen.getByRole('button',{name:'创建'}));
 expect(create).toHaveBeenCalledWith(expect.objectContaining({name:'前视相机',kind:'component',component_type:'camera',model:'camera-a',camera:{width:1280,height:720,fps:30,fov_deg:90}}));
});
// 电机创建必须提供型号、CAN地址与已有关节绑定，并携带机械映射。
test('creates a configured motor with bus address and joint',()=>{
 const create=vi.fn();render(<ComponentDialog definition={definition} models={models} names={[]} onClose={()=>{}} onCreate={create}/>);
 fireEvent.change(screen.getByLabelText('组件名称'),{target:{value:'驱动电机'}});
 fireEvent.click(screen.getByRole('tab',{name:'电机'}));
 fireEvent.change(screen.getByLabelText('电机标识'),{target:{value:'drive'}});fireEvent.change(screen.getByLabelText('设备地址'),{target:{value:'2'}});
 fireEvent.click(screen.getByRole('button',{name:'创建'}));
 expect(create).toHaveBeenCalledWith(expect.objectContaining({component_type:'motor',motor:expect.objectContaining({name:'drive',model:'DJI_M3508',bus:'can0',id:2,joint:'wheel',ratio:1,direction:1})}));
});

test('large icon tabs expose distinct settings and preserve drafts',()=>{
 const create=vi.fn();render(<ComponentDialog definition={definition} models={models} names={[]} onClose={()=>{}} onCreate={create}/>);
 expect(screen.getAllByRole('tab')).toHaveLength(5);
 for(const tab of screen.getAllByRole('tab'))expect(tab.querySelector('svg')).not.toBeNull();
 fireEvent.change(screen.getByLabelText('组件名称'),{target:{value:'测试'}});
 fireEvent.click(screen.getByRole('tab',{name:'相机'}));
 fireEvent.change(screen.getByLabelText('图像宽度（px）'),{target:{value:'1920'}});
 fireEvent.click(screen.getByRole('tab',{name:'图传'}));
 expect(screen.queryByLabelText('图像宽度（px）')).toBeNull();
 fireEvent.change(screen.getByLabelText('目标码率（Mbps）'),{target:{value:'12'}});
 fireEvent.click(screen.getByRole('tab',{name:'相机'}));
 expect(screen.getByLabelText('图像宽度（px）')).toHaveValue(1920);
 fireEvent.change(screen.getByLabelText('水平视场角（°）'),{target:{value:'180'}});
 expect(screen.getByRole('button',{name:'创建'})).toBeDisabled();
 fireEvent.click(screen.getByRole('tab',{name:'图传'}));
 expect(screen.getByLabelText('目标码率（Mbps）')).toHaveValue(12);
 fireEvent.click(screen.getByRole('button',{name:'创建'}));
 expect(create).toHaveBeenCalledWith(expect.objectContaining({name:'测试',component_type:'video',video:{codec:'h264',bitrate_mbps:12}}));
 expect(create.mock.calls[0][0].camera).toBeUndefined();
});

// MID360 creation carries its own profile and rejects impossible Webots sampling grids.
test('creates a typed MID360 component with opt-in simulation',()=>{
 const create=vi.fn();render(<ComponentDialog definition={definition} models={models} names={[]} onClose={()=>{}} onCreate={create}/>);
 fireEvent.change(screen.getByLabelText('组件名称'),{target:{value:'导航雷达'}});fireEvent.click(screen.getByRole('tab',{name:'激光雷达'}));
 fireEvent.change(screen.getByLabelText('水平采样数'),{target:{value:'128'}});expect(screen.getByRole('button',{name:'创建'})).toBeDisabled();
 fireEvent.change(screen.getByLabelText('水平采样数'),{target:{value:'1024'}});fireEvent.click(screen.getByRole('button',{name:'创建'}));
 expect(create).toHaveBeenCalledWith(expect.objectContaining({name:'导航雷达',component_type:'lidar',model:'Livox MID-360',lidar:expect.objectContaining({enabled:false,max_range_m:40,horizontal_resolution:1024,vertical_resolution:64})}));
});
// A0实例换算必须显式输入，不能拿型号校验占位值用于运行。
test('requires explicit A0 instance scaling and creates a complete M9025 motor',()=>{
 const create=vi.fn(),a0=[{name:'M9025_Demo',protocol:'a0_current'}] as DeviceModel[];
 render(<ComponentDialog definition={definition} models={a0} names={[]} onClose={()=>{}} onCreate={create}/>);
 fireEvent.change(screen.getByLabelText('组件名称'),{target:{value:'M9025演示电机'}});fireEvent.click(screen.getByRole('tab',{name:'电机'}));
 expect(screen.getByRole('button',{name:'创建'})).toBeDisabled();
 fireEvent.change(screen.getByLabelText(/速度换算/),{target:{value:'0'}});expect(screen.getByRole('button',{name:'创建'})).toBeDisabled();
 fireEvent.change(screen.getByLabelText(/速度换算/),{target:{value:'0.01'}});
 fireEvent.change(screen.getByLabelText('编码器每圈计数'),{target:{value:'65537'}});expect(screen.getByRole('button',{name:'创建'})).toBeDisabled();
 fireEvent.change(screen.getByLabelText('编码器每圈计数'),{target:{value:'65535'}});fireEvent.click(screen.getByRole('button',{name:'创建'}));
 expect(create).toHaveBeenCalledWith(expect.objectContaining({motor:expect.objectContaining({protocol_config:{speed_rad_per_count:0.01,encoder_counts_per_turn:65535}})}));
});

test('uses the one available drive and skips occupied and passive hinges',()=>{
 const create=vi.fn();
 const hinges=['wheel','idler','lift'].map(name=>({name,passive:name==='idler',anchor:[0,0,.02],axis:[0,1,0],min_stop:null,max_stop:null}));
 const d={...definition,visual:{url:'test.glb',poster:'',up_axis:'Z',triangles:0,nodes:[],hinges},
  motors:[{joint:'wheel',bus:'can0',id:1,name:'wheel_motor',model:'DJI_M3508'}]};
 render(<ComponentDialog definition={d} models={models} names={[]} onClose={()=>{}} onCreate={create}/>);
 fireEvent.change(screen.getByLabelText('组件名称'),{target:{value:'升降'}});
 fireEvent.click(screen.getByRole('tab',{name:'电机'}));
 expect(screen.getByText(/模型转轴/)).toHaveTextContent('20.0');
 fireEvent.click(screen.getByRole('button',{name:'创建'}));
 expect(create).toHaveBeenCalledWith(expect.objectContaining({motor:expect.objectContaining({name:'lift_motor',joint:'lift',id:2})}));
});

test('two unbound drives require a choice or an exact motor identifier',()=>{
 const create=vi.fn();
 render(<ComponentDialog definition={{...definition,joints:['a','b']}} models={models} names={[]} onClose={()=>{}} onCreate={create}/>);
 fireEvent.change(screen.getByLabelText('组件名称'),{target:{value:'右侧'}});
 fireEvent.click(screen.getByRole('tab',{name:'电机'}));
 expect(screen.getByRole('button',{name:'创建'})).toBeDisabled();
 fireEvent.change(screen.getByLabelText('电机标识'),{target:{value:'a'}});
 fireEvent.change(screen.getByLabelText('电机标识'),{target:{value:'b_motor'}});
 fireEvent.click(screen.getByRole('button',{name:'创建'}));
 expect(create).toHaveBeenCalledWith(expect.objectContaining({motor:expect.objectContaining({joint:'b'})}));
});

const dm = builtins.find(m=>m.name==='DM_J4310')!;
const legacy = builtins.find(m=>m.name==='J6006')!;
const choose = async (field:string, option:string) => {
 fireEvent.mouseDown(screen.getByRole('combobox',{name:field}));
 fireEvent.click(await screen.findByRole('option',{name:option}));
};

test('editing a legacy component migrates only the mode and keeps its CAN address and feedback scale', async () => {
 const wire={master_id:17,dm_queries:true,position_range_rad:12.5,velocity_range_rad_s:45};
 const original:ComponentEntry={name:'肘部',kind:'component',component_type:'motor',motor:{
  name:'elbow',model:dm.name,bus:'can0',id:1,joint:'wheel',ratio:1,direction:1,encoder_offset_rad:0,
  protocol_config:{...wire,mit:true},
 }};
 const update=vi.fn();
 const fields=(entry:ComponentEntry)=><ComponentFields definition={definition} models={[dm,legacy]} entry={entry} onChange={update}/>;
 const view=render(fields(original));
 expect(screen.getByRole('combobox',{name:'指令模式'})).toHaveTextContent('MIT');
 expect(update).not.toHaveBeenCalled();
 await choose('指令模式','位置速度');
 const changed=update.mock.calls[0][0];
 expect(changed.motor.protocol_config).toEqual(wire);
 expect(changed.motor.drive).toEqual({control_mode:'position_velocity'});
 view.rerender(fields(changed));
 expect(screen.getByRole('combobox',{name:'指令模式'})).toHaveTextContent('位置速度');
 fireEvent.click(screen.getByRole('button',{name:/仿真伺服参数/}));
 fireEvent.change(await screen.findByLabelText(/位置环 Kp/),{target:{value:'5'}});
 expect(update.mock.calls[1][0].motor.drive).toEqual({control_mode:'position_velocity',servo:{position_kp:5}});
 expect(update.mock.calls[1][0].motor.protocol_config).toEqual(wire);
 expect(original.motor?.protocol_config).toHaveProperty('mit',true);
});

test('new Damiao motors expose only relevant servo parameters and reject invalid tuning or device addresses', async () => {
 const create=vi.fn();
 render(<ComponentDialog definition={definition} models={[dm,legacy]} names={[]} onClose={()=>{}} onCreate={create}/>);
 fireEvent.change(screen.getByLabelText('组件名称'),{target:{value:'关节'}});
 fireEvent.click(screen.getByRole('tab',{name:'电机'}));
 const submit=screen.getByRole('button',{name:'创建'});
 const id=screen.getByLabelText('设备地址');
 fireEvent.change(id,{target:{value:'16'}});
 expect(submit).toBeDisabled();
 fireEvent.change(id,{target:{value:'1'}});
 expect(screen.getByRole('combobox',{name:'指令模式'})).toHaveTextContent('速度');
 expect(screen.getByText(/不会切换电控发帧模式/)).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:/仿真伺服参数/}));
 const gain=await screen.findByLabelText(/速度环 Kp/);
 expect(screen.queryByLabelText(/位置环 Kp/)).toBeNull();
 fireEvent.change(gain,{target:{value:'0'}});
 expect(submit).toBeDisabled();
 expect(gain).toHaveAttribute('aria-invalid','true');
 fireEvent.change(gain,{target:{value:'1.5'}});
 fireEvent.change(screen.getByLabelText(/速度环 Ki/),{target:{value:'0'}});
 await choose('指令模式','位置速度');
 fireEvent.change(screen.getByLabelText(/位置环 Kp/),{target:{value:'2'}});
 fireEvent.change(screen.getByLabelText(/减速度/),{target:{value:'100001'}});
 expect(submit).toBeDisabled();
 fireEvent.change(screen.getByLabelText(/减速度/),{target:{value:''}});
 await choose('指令模式','力位混控');
 fireEvent.click(submit);
 expect(create.mock.calls[0][0].motor.drive).toEqual({
   control_mode:'position_force', servo:{velocity_kp:1.5, velocity_ki:0, position_kp:2},
 });
 expect(create.mock.calls[0][0].motor.protocol_config).toBeUndefined();
});

test('MIT receives frame gains. Switching to J6006 removes Damiao settings despite the shared base codec', async () => {
 const create=vi.fn();
 render(<ComponentDialog definition={definition} models={[dm,legacy]} names={[]} onClose={()=>{}} onCreate={create}/>);
 fireEvent.change(screen.getByLabelText('组件名称'),{target:{value:'关节'}});
 fireEvent.click(screen.getByRole('tab',{name:'电机'}));
 await choose('指令模式','MIT');
 expect(screen.getByText(/Kp、Kd 和前馈力矩/)).toBeVisible();
 expect(screen.queryByRole('button',{name:/仿真伺服参数/})).toBeNull();
 await choose('电机型号','J6006');
 expect(screen.queryByRole('combobox',{name:'指令模式'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'创建'}));
 expect(create.mock.calls[0][0].motor).toMatchObject({model:'J6006',protocol_config:null});
 expect(create.mock.calls[0][0].motor).not.toHaveProperty('drive');
});
