import {afterEach,expect,test} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {useState} from 'react';
import CameraCaptureFields from '@/devices/CameraCaptureFields';
import type {ComponentEntry,Definition} from '@/api';
const definition:Definition={definition_id:'test',instance_id:'a',version:'1',can_buses:[],serial_ports:[],programs:[],motors:[],imus:[],remotes:[],camera_mounts:['GIMBAL_PITCH_LINK']};
afterEach(cleanup);
// Capture stays opt-in; enabling and selecting a real mount preserve image settings and local pose.
test('edits opt-in camera mounting without changing resolution',()=>{
 function Harness(){const [camera,setCamera]=useState<NonNullable<ComponentEntry['camera']>>({width:320,height:240,fps:15,fov_deg:80});return <><CameraCaptureFields camera={camera} onChange={setCamera} definition={definition}/><output>{JSON.stringify(camera)}</output></>}
 render(<Harness/>);expect(screen.queryByLabelText('安装节点')).not.toBeInTheDocument();fireEvent.click(screen.getByRole('switch',{name:'启用仿真采集'}));
 fireEvent.mouseDown(screen.getByRole('combobox',{name:'安装节点'}));fireEvent.click(screen.getByRole('option',{name:'GIMBAL_PITCH_LINK'}));
 fireEvent.change(screen.getByRole('spinbutton',{name:'X（m）'}),{target:{value:'0.2'}});
 const value=JSON.parse(screen.getByRole('status').textContent!);expect(value.mount.parent).toBe('GIMBAL_PITCH_LINK');expect(value.mount.translation_m).toEqual([0.2,0,0]);expect(value.width).toBe(320);expect(value.mount.rotation).toEqual([0,0,1,0]);
});
// Read-only base PROTOs cannot enable camera load or change mount parameters.
test('base camera controls are read only',()=>{render(<CameraCaptureFields camera={{width:320,height:240,fps:15,fov_deg:80,enabled:true}} onChange={()=>{throw Error('readonly')}} definition={definition} disabled/>);expect(screen.getByRole('switch')).toBeDisabled();expect(screen.getByRole('spinbutton',{name:'X（m）'})).toBeDisabled();});
