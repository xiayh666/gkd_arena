import {afterEach,beforeEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '../../fixtures/render';
import {useEffect} from 'react';
import DeviceLibrary,{type DeviceModelEntry} from '@/devices/DeviceLibrary';
import {Notifications} from '@/ui/notifications';
import type {DeviceModel} from '@/api';
import rawSchemas from '../../../../crates/arena-devices/src/profile_schema.json';
import builtins from '../../../../crates/arena-devices/src/models.json';
vi.mock('@/devices/DeviceModelViewport',()=>({default:(props:any)=>{useEffect(()=>props.onReady(),[props.onReady]);return <canvas data-ready="true" data-testid="device-renderer"/>;}}));
const model:DeviceModel={...builtins[0],name:'Builtin',product_key:'dji-m3508'};
let records:DeviceModelEntry[],writes:number,conflict=false;const select=vi.fn();
beforeEach(()=>{const data=new Map<string,string>();Object.defineProperty(window,'localStorage',{configurable:true,value:{getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>data.set(key,value),removeItem:(key:string)=>data.delete(key)}});records=[{definition:model,revision:'r1',read_only:true},{definition:{...model,name:'Custom'},revision:'r1',read_only:false}];writes=0;conflict=false;
 vi.spyOn(globalThis,'fetch').mockImplementation(async(url,options)=>{
  const path=String(url);
  if(path.endsWith('device-protocols'))return new Response(JSON.stringify({protocols:rawSchemas.map(s=>({...s,example:builtins.find(m=>m.protocol===s.id)}))}));
  if(path.endsWith('/details')){const record=records.find(e=>path.includes('/'+e.definition.name+'/'));return new Response(JSON.stringify({usage:[{library:'fixture',robot:'infantry',version:'1',proto_id:'base',proto_name:'基础',proto_revision:'proto1',is_current_proto:true,model_revision:'r0',component:'motor:drive',component_name:'驱动电机',scenes:[{project:'project',scene:'ordinary',instance:'robot-0'}]}],history:[{...record,is_current:true}],usage_available:true,history_available:true}));}
  if(options?.method==='PUT'){writes++;if(conflict)return new Response(JSON.stringify({message:'revision conflict'}),{status:409});const body=JSON.parse(String(options.body));const saved={definition:body.definition,revision:'r'+(writes+1),read_only:false};records=records.filter(e=>e.definition.name!==saved.definition.name).concat(saved);return new Response(JSON.stringify(saved));}
  if(options?.method==='DELETE'){writes++;const name=decodeURIComponent(path.split('/').at(-1)!);records=records.filter(e=>e.definition.name!==name);return new Response(JSON.stringify({deleted:true}));}
  return new Response(JSON.stringify({models:records}));
 });
});
afterEach(()=>{cleanup();vi.restoreAllMocks();select.mockReset();});
function element(selected:string|null){return <Notifications><DeviceLibrary models={records.map(e=>e.definition)} selected={selected} onSelect={select}/></Notifications>;}
const setup=(selected:string|null)=>render(element(selected));
test('Damiao profiles distinguish manufacturer specifications, output-shaft feedback and per-instance mode', async () => {
 const definition=builtins.find(m=>m.name==='DM_J4310')!;
 records=[{definition,read_only:true,revision:'dm-1'}];
 setup(definition.name);
 const panel=within(await screen.findByLabelText('型号信息面板'));
 expect(await panel.findByText('厂家控制模式')).toBeVisible();
 expect(panel.getByText('由机器人组件逐台设置')).toBeVisible();
 expect(panel.getByText('指令模式')).toBeVisible();
 expect(panel.getByText('输出轴')).toBeVisible();
 expect(panel.getByLabelText('输出轴峰值（N·m）')).toHaveValue(7);
 expect(panel.getByLabelText('输出轴峰值（N·m）')).toHaveAttribute('readonly');
 expect(panel.getByLabelText('力矩反馈范围（N·m）')).toHaveValue('10');
 expect(panel.queryByText('速度')).toBeNull();
 expect(panel.getByLabelText('速度指令上限（rad/s）')).toHaveAttribute('readonly');
 expect(panel.getByRole('combobox',{name:'协议'})).toHaveTextContent('达妙 CAN');
 expect(panel.queryByLabelText('减速比')).toBeNull();
 expect(panel.getByText(/已有装配的参数快照/)).toBeVisible();
 expect(writes).toBe(0);
});
test('custom Damiao shaft limits can be edited and cleared without rewriting the CAN range', async () => {
 const base=builtins.find(m=>m.name==='DM_J8009P')!;
 const definition={...base,name:'Arm_motor',product_key:'dm-j8009p'};
 records=[{definition,read_only:false,revision:'arm-1'}];
 setup(definition.name);
 const field=await screen.findByLabelText('输出轴峰值（N·m）');
 expect(field).toHaveAttribute('placeholder','40');
 fireEvent.change(field,{target:{value:'18'}});
 await waitFor(()=>expect(records[0].definition.torque_nm_at_limit).toBe(18),{timeout:3000});
 fireEvent.change(screen.getByLabelText('输出轴峰值（N·m）'),{target:{value:''}});
 await waitFor(()=>expect(records[0].definition.torque_nm_at_limit).toBeNull(),{timeout:3000});
 expect(records[0].definition.parameters).toEqual(base.parameters);
 expect(screen.getByLabelText('力矩反馈范围（N·m）')).toHaveValue('54');
});
test('a model without a 3D resource opens from its data without creating a renderer', async () => {
 const entry = records[1];
 entry.definition = {...entry.definition, product_key:undefined};
 setup(null);
 fireEvent.click(await screen.findByRole('button',{name:'Custom'}));
 await waitFor(() => expect(select).toHaveBeenCalledExactlyOnceWith('Custom'));
 expect(screen.queryByTestId('device-renderer')).toBeNull();
});

test('the card hands its mounted device renderer to the selected route', async () => {
 const view = setup(null);
 fireEvent.click(await screen.findByRole('button',{name:'Builtin'}));
 const canvas = await screen.findByTestId('device-renderer');
 await waitFor(() => expect(select).toHaveBeenCalledExactlyOnceWith('Builtin'));
 expect(canvas).not.toBeVisible();
 view.rerender(element('Builtin'));
 expect(screen.getByTestId('device-renderer')).toBe(canvas);
 expect(canvas).toBeVisible();
});

// 内置只读，复制完整协议和产品模型关联。
test('copies a built-in model through the context menu',async()=>{setup('Builtin');expect(await screen.findByLabelText('命令上限')).toHaveAttribute('readonly');await screen.findByRole('combobox',{name:'协议'});fireEvent.click(screen.getByRole('button',{name:'型号菜单'}));fireEvent.click(screen.getByRole('menuitem',{name:'复制为新型号'}));const dialog=await screen.findByRole('dialog');fireEvent.change(within(dialog).getByLabelText('型号名称'),{target:{value:'Custom_Copy'}});fireEvent.click(within(dialog).getByRole('button',{name:'创建'}));await waitFor(()=>expect(records.some(e=>e.definition.name==='Custom_Copy')).toBe(true));expect(records.find(e=>e.definition.name==='Custom_Copy')?.definition).toMatchObject({parameters:model.parameters,product_key:'dji-m3508'});expect(writes).toBe(1);});
// 普通字段默认保存，无保存按钮，不修改内置数据。
test('autosaves custom model fields',async()=>{setup('Custom');fireEvent.change(await screen.findByLabelText('命令上限'),{target:{value:'4321'}});await waitFor(()=>expect(writes).toBe(1),{timeout:3000});expect(records.find(e=>e.definition.name==='Custom')?.definition.command_limit).toBe(4321);expect(records[0].definition.command_limit).toBe(model.command_limit);expect(screen.queryByRole('button',{name:'保存'})).not.toBeInTheDocument();});
// 无效JSON草稿重挂载仍在，修复后连同其他字段同步。
test('preserves an incomplete parameter draft across reload',async()=>{const view=setup('Custom');fireEvent.change(await screen.findByLabelText('协议参数 JSON'),{target:{value:'{'}});fireEvent.change(screen.getByLabelText('减速比'),{target:{value:'42'}});view.unmount();expect(writes).toBe(0);setup('Custom');expect(await screen.findByLabelText('协议参数 JSON')).toHaveValue('{');expect(screen.getByLabelText('减速比')).toHaveValue(42);fireEvent.change(screen.getByLabelText('协议参数 JSON'),{target:{value:JSON.stringify(model.parameters)}});await waitFor(()=>expect(writes).toBe(1),{timeout:3000});expect(records.find(e=>e.definition.name==='Custom')?.definition.reduction).toBe(42);});
// 同一组件切换身份时草稿不会流到下一个型号。
test('isolates drafts when switching models',async()=>{const view=setup('Custom');fireEvent.change(await screen.findByLabelText('协议参数 JSON'),{target:{value:'{'}});fireEvent.change(screen.getByLabelText('减速比'),{target:{value:'42'}});view.rerender(element('Builtin'));expect(await screen.findByLabelText('减速比')).toHaveValue(model.reduction);view.rerender(element('Custom'));expect(await screen.findByLabelText('减速比')).toHaveValue(42);expect(screen.getByLabelText('协议参数 JSON')).toHaveValue('{');expect(writes).toBe(0);});
// 修订冲突保留草稿；显式重试以最新修订提交。
test('preserves conflicting edits and retries explicitly',async()=>{conflict=true;setup('Custom');fireEvent.change(await screen.findByLabelText('减速比'),{target:{value:'42'}});await screen.findByText(/草稿已保留。通过菜单/);expect(writes).toBe(1);expect(JSON.parse(localStorage.getItem('arena.device-model.Custom')!).draft.reduction).toBe(42);conflict=false;records=records.map(e=>e.definition.name==='Custom'?{...e,revision:'external'}:e);fireEvent.click(screen.getByRole('button',{name:'型号菜单'}));fireEvent.click(screen.getByRole('menuitem',{name:'以当前草稿重试'}));await waitFor(()=>expect(writes).toBe(2),{timeout:3000});expect(records.find(e=>e.definition.name==='Custom')?.definition.reduction).toBe(42);});
// 使用情况展示冻结修订及场景；下架前需要确认。
test('shows exact usage and confirms deletion',async()=>{setup('Custom');fireEvent.click(await screen.findByRole('tab',{name:'使用情况'}));expect(await screen.findByText('驱动电机')).toBeInTheDocument();expect(screen.getByText('历史型号修订')).toBeInTheDocument();expect(screen.getByText(/ordinary/)).toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'型号菜单'}));fireEvent.click(screen.getByRole('menuitem',{name:'删除型号'}));const dialog=await screen.findByRole('dialog');expect(within(dialog).getByText(/有 1 个组件引用/)).toBeInTheDocument();expect(writes).toBe(0);fireEvent.click(within(dialog).getByRole('button',{name:'删除'}));await waitFor(()=>expect(writes).toBe(1));expect(select).toHaveBeenCalledWith(null);});
// 检索只改变Grid目录，不混入商品照片预览。
test('filters cards without using product photos as previews',async()=>{setup(null);fireEvent.change(screen.getByPlaceholderText('搜索电机型号'),{target:{value:'Custom'}});expect(await screen.findByRole('button',{name:'Custom'})).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Builtin'})).not.toBeInTheDocument();expect(document.querySelector('img[src*="assets/devices"]')).toBeNull();expect(await screen.findByLabelText('Custom 设备三维预览')).toHaveAttribute('data-model-source',expect.stringContaining('dji-m3508.glb'));expect(screen.queryByTestId('device-renderer')).toBeNull();});
// 协议切换同时替换控制模式/参数模板，输入逗号期间不破坏地址文本。
test('switches protocol as one valid definition and preserves address editing',async()=>{setup('Custom');const ids=await screen.findByLabelText('控制帧 ID');fireEvent.focus(ids);fireEvent.change(ids,{target:{value:'0x200, '}});expect(ids).toHaveValue('0x200, ');expect(screen.getByText(/控制帧数量|参数超出范围/)).toBeInTheDocument();expect(writes).toBe(0);fireEvent.change(ids,{target:{value:'0x200, 0x1ff'}});fireEvent.blur(ids);fireEvent.mouseDown(screen.getByRole('combobox',{name:'协议'}));fireEvent.click(await screen.findByRole('option',{name:'浮点速度 CAN'}));await waitFor(()=>expect(writes).toBe(1),{timeout:3000});expect(records.find(e=>e.definition.name==='Custom')?.definition).toMatchObject({protocol:'float_velocity',command_mode:'velocity',parameters:builtins[3].parameters});});

// 查询暂时失败后菜单重新加载会重试详情，不要求刷新整个浏览器。
test('recovers a failed usage request through reload',async()=>{const normal=globalThis.fetch;let offline=true;vi.spyOn(globalThis,'fetch').mockImplementation(async(url,options)=>String(url).endsWith('/details')&&offline?new Response(JSON.stringify({message:'database unavailable'}),{status:503}):normal(url,options));setup('Custom');fireEvent.click(await screen.findByRole('tab',{name:'使用情况'}));expect(await screen.findByText(/database unavailable/)).toBeInTheDocument();offline=false;fireEvent.click(screen.getByRole('button',{name:'型号菜单'}));fireEvent.click(screen.getByRole('menuitem',{name:'重新加载型号'}));expect(await screen.findByText('驱动电机')).toBeInTheDocument();});

// 三维视图右键仅供OrbitControls平移，不弹任何菜单；管理仍由显式菜单进入。
test('does not open a menu on the model viewport',async()=>{setup('Custom');await screen.findByLabelText('命令上限');fireEvent.contextMenu(screen.getByTestId('device-renderer'));expect(screen.queryByRole('menu')).not.toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'型号菜单'}));expect(screen.getByRole('menuitem',{name:'复制为新型号'})).toBeInTheDocument();});
// 内置只读仅限制参数编辑，库成员可以删除。
test('allows removing a built-in from the directory',async()=>{setup(null);fireEvent.contextMenu(await screen.findByRole('button',{name:'Builtin'}));fireEvent.click(screen.getByRole('menuitem',{name:'删除型号'}));const dialog=await screen.findByRole('dialog');fireEvent.click(within(dialog).getByRole('button',{name:'删除'}));await waitFor(()=>expect(records.some(e=>e.definition.name==='Builtin')).toBe(false));});
// 空库的新建表单不继承示例参数，必须显式填写后才提交。
test('creates a blank model in an empty directory',async()=>{records=[];setup(null);await waitFor(()=>expect(screen.getByLabelText('设备型号库')).toBeInTheDocument());fireEvent.contextMenu(screen.getByLabelText('设备型号库'));await waitFor(()=>expect(screen.getByRole('menuitem',{name:'新建型号'})).toBeEnabled());fireEvent.click(screen.getByRole('menuitem',{name:'新建型号'}));const dialog=await screen.findByRole('dialog');const form=within(dialog);expect(form.queryByLabelText('基于型号')).not.toBeInTheDocument();expect(form.getByLabelText('命令上限')).toHaveValue(null);expect(form.getByLabelText('减速比')).toHaveValue(null);expect(form.getByLabelText('参数来源')).toHaveValue('');fireEvent.change(form.getByLabelText('型号名称'),{target:{value:'FirstMotor'}});expect(form.getByRole('button',{name:'创建'})).toBeDisabled();fireEvent.mouseDown(form.getByRole('combobox',{name:'协议'}));fireEvent.click(await screen.findByRole('option',{name:'浮点速度 CAN'}));expect(form.getByLabelText('命令上限')).toHaveValue(null);expect(form.getByLabelText('协议参数 JSON')).toHaveValue('{}');const example=builtins.find(m=>m.protocol==='float_velocity')!;fireEvent.change(form.getByLabelText('命令上限'),{target:{value:'20'}});fireEvent.change(form.getByLabelText('减速比'),{target:{value:'2'}});fireEvent.change(form.getByLabelText('参数来源'),{target:{value:'User measured'}});fireEvent.change(form.getByLabelText('协议参数 JSON'),{target:{value:JSON.stringify(example.parameters)}});fireEvent.click(form.getByRole('button',{name:'创建'}));await waitFor(()=>expect(records.some(e=>e.definition.name==='FirstMotor')).toBe(true));expect(records[0].definition).toMatchObject({command_limit:20,reduction:2,parameter_source:'User measured'});expect(records[0].definition.product_key).toBeUndefined();});

test.each(['button','context'] as const)('device card %s opens only the selected model actions',async trigger=>{
 setup(null);
 const card=await screen.findByRole('button',{name:'Custom'});
 const manage=screen.getAllByRole('button',{name:'管理型号'})
  .find(button=>button.getAttribute('aria-description')==='Custom')!;
 if (trigger==='button') fireEvent.click(manage);
 else fireEvent.contextMenu(card);
 expect(screen.getAllByRole('menuitem')).toHaveLength(2);
 expect(screen.getByRole('menuitem',{name:'删除型号'})).toBeInTheDocument();
 expect(screen.queryByRole('menuitem',{name:'新建型号'})).toBeNull();
 fireEvent.click(screen.getByRole('menuitem',{name:'复制为新型号'}));
 const form=within(await screen.findByRole('dialog'));
 expect(form.getByRole('combobox',{name:'基于型号'})).toHaveTextContent('Custom');
 expect(select).not.toHaveBeenCalled();
 expect(writes).toBe(0);
});

test.each(['button','context'] as const)('device directory %s offers creation and restore without a card target',async trigger=>{
 setup(null);
 await screen.findByRole('button',{name:'Builtin'});
 if (trigger==='button') fireEvent.click(screen.getByRole('button',{name:'型号库'}));
 else fireEvent.contextMenu(screen.getByLabelText('设备型号库'));
 expect(screen.getAllByRole('menuitem')).toHaveLength(2);
 expect(screen.getByRole('menuitem',{name:'新建型号'})).toBeInTheDocument();
 expect(screen.getByRole('menuitem',{name:'恢复内置型号'})).toBeInTheDocument();
 expect(screen.queryByRole('menuitem',{name:'删除型号'})).toBeNull();
 expect(select).not.toHaveBeenCalled();
 expect(writes).toBe(0);
});
