import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '../../fixtures/render';
import {useState} from 'react';
import {Notifications} from '@/ui/notifications';
import {useRobotInterfaces} from '@/robots/RobotInterfaces';
import type {Definition,RobotVariantSpec} from '@/api';
const definition={definition_id:'robot',version:'1',instance_id:'a',can_buses:['can0'],serial_ports:['imu'],motors:[{name:'drive',model:'DJI_M3508',bus:'can0',id:1,joint:'wheel'}],imus:[{name:'imu',serial_port:'imu'}],remotes:[],programs:[{id:'control',depends_on:[],critical:true,interfaces:['can0']}]} as Definition;
let latest:RobotVariantSpec;const visit=vi.fn();
function Harness({readOnly=false}:{readOnly?:boolean}){const [spec,setSpec]=useState<RobotVariantSpec>({name:'custom',colors:{},motors:{}}),[selected,onSelect]=useState<string|null>('can:can0');latest=spec;const editor=useRobotInterfaces({definition,spec,patch:patch=>setSpec(s=>({...s,...patch})),readOnly,selected,onSelect,onVisit:visit});return <>{editor.list}{editor.properties}</>;}
const setup=(readOnly=false)=>render(<Notifications><Harness readOnly={readOnly}/></Notifications>);
afterEach(()=>{cleanup();visit.mockReset();});
// 新接口按类型创建，网络参数与所选接口属性来自同一份PROTO草稿。
test('creates a network endpoint through the typed menu dialog',async()=>{
 setup();
 expect(screen.getByRole('button',{name:'添加接口'})).toBeEnabled();
 fireEvent.contextMenu(screen.getByLabelText('机器人接口'));
 expect(screen.getAllByRole('menuitem')).toHaveLength(1);
 fireEvent.click(screen.getByRole('menuitem',{name:'添加接口'}));const dialog=await screen.findByRole('dialog');
 fireEvent.click(within(dialog).getByRole('tab',{name:'网络'}));fireEvent.change(within(dialog).getByLabelText('接口名称'),{target:{value:'vision'}});
 fireEvent.click(within(dialog).getByRole('button',{name:'创建'}));
 expect(screen.getByRole('treeitem',{name:'网络 vision'})).toBeInTheDocument();expect(latest.interfaces?.network[0]).toMatchObject({name:'vision',port:9000,protocol:'udp'});
 fireEvent.click(screen.getByRole('checkbox',{name:'control'}));expect(latest.interfaces?.programs.control).toEqual(['can0','vision']);
});
// 重命名接口时同步改写电机与程序引用，拒绝占用删除。
test('renames an occupied interface atomically and prevents deletion',()=>{
 setup();
 fireEvent.contextMenu(screen.getByRole('treeitem',{name:'CAN can0'}));
 expect(screen.queryByRole('menuitem',{name:'添加接口'})).toBeNull();
 expect(screen.getByRole('menuitem',{name:'重命名'})).not.toHaveAttribute('aria-disabled','true');
 expect(screen.getByRole('menuitem',{name:'删除接口'})).toHaveAttribute('aria-disabled','true');fireEvent.keyDown(screen.getByRole('menu'),{key:'Escape'});
 const field=screen.getByLabelText('接口名称');fireEvent.change(field,{target:{value:'drive_bus'}});fireEvent.blur(field);
 expect(latest.interfaces?.can[0].name).toBe('drive_bus');expect(latest.interfaces?.components['motor:drive']).toEqual({interface:'drive_bus',address:1});expect(latest.interfaces?.programs.control).toEqual(['drive_bus']);
 fireEvent.click(screen.getByRole('button',{name:'查看组件 drive'}));expect(visit).toHaveBeenCalledWith('motor:drive');
});
test('opens the create dialog directly from the add button',async()=>{
 setup();
 fireEvent.click(screen.getByRole('button',{name:'添加接口'}));
 expect(await screen.findByRole('dialog')).toBeVisible();
 expect(screen.queryByRole('menu')).toBeNull();
});

test('keeps base PROTO interfaces read-only and hides the creation shortcut',()=>{
 setup(true);
 expect(screen.getByLabelText('接口名称')).toBeDisabled();
 expect(screen.queryByRole('button',{name:'添加接口'})).toBeNull();
 fireEvent.contextMenu(screen.getByRole('treeitem',{name:'CAN can0'}));
 expect(screen.queryByRole('menuitem',{name:'添加接口'})).toBeNull();
 for (const name of ['重命名','删除接口']) {
  expect(screen.getByRole('menuitem',{name})).toHaveAttribute('aria-disabled','true');
 }
});

test('the blank-area command respects a read-only PROTO',()=>{
 setup(true);
 fireEvent.contextMenu(screen.getByLabelText('机器人接口'));
 expect(screen.getAllByRole('menuitem')).toHaveLength(1);
 expect(screen.getByRole('menuitem',{name:'添加接口'})).toHaveAttribute('aria-disabled','true');
});
