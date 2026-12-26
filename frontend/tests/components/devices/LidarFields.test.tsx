import {afterEach,expect,test} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {useState} from 'react';
import LidarFields,{defaultLidar,invalidLidar} from '@/devices/LidarFields';
import type {Definition} from '@/api';
const definition={camera_mounts:['GIMBAL_PITCH_LINK']} as Definition;
afterEach(cleanup);
// Physical mounting edits preserve the independent depth profile and opt-in switch.
test('edits lidar mounting and sampling independently',()=>{
 function Harness(){const [lidar,setLidar]=useState(defaultLidar());return <><LidarFields lidar={lidar} onChange={setLidar} definition={definition}/><output>{JSON.stringify(lidar)}</output></>}
 render(<Harness/>);expect(screen.getByRole('switch',{name:'启用仿真采集'})).not.toBeChecked();fireEvent.click(screen.getByRole('switch',{name:'启用仿真采集'}));
 fireEvent.mouseDown(screen.getByRole('combobox',{name:'安装节点'}));fireEvent.click(screen.getByRole('option',{name:'GIMBAL_PITCH_LINK'}));
 fireEvent.change(screen.getByRole('spinbutton',{name:'Z（m）'}),{target:{value:'0.25'}});
 const value=JSON.parse(screen.getByRole('status').textContent!);expect(value.mount.parent).toBe('GIMBAL_PITCH_LINK');expect(value.mount.translation_m).toEqual([0,0,.25]);expect(value.horizontal_resolution).toBe(1024);expect(value.enabled).toBe(true);
});
// Prevent Webots silently coercing an impossible layer/resolution profile.
test('validates MID360 sampling limits and mount axes',()=>{
 const l=defaultLidar();expect(invalidLidar(l)).toBe(false);expect(invalidLidar({...l,horizontal_resolution:128,vertical_resolution:128})).toBe(true);expect(invalidLidar({...l,max_range_m:71})).toBe(true);expect(invalidLidar({...l,mount:{...l.mount,rotation:[0,0,0,0]}})).toBe(true);
});
