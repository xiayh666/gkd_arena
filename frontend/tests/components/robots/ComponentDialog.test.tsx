import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import ComponentDialog from '@/robots/ComponentDialog';
import type {Definition,DeviceModel} from '@/api';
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
