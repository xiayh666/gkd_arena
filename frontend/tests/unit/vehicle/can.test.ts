import {expect,test} from 'vitest';
import type {Definition,DeviceModel} from '@/api';
import {Trace, frameKey, parseLine, parseTrace, traceLine, validPacket} from '@/vehicle/can';
import {bindings, identify} from '@/vehicle/feedback';
import {validBatch} from '@/vehicle/simulation';
import {accountScope, agentURL, mountKey, validHost} from '@/vehicle/registry';

test('records preserve timestamps, channel, frame type, payload and invalid counts',()=>{
  for(const line of [
    '(52.123456) can0 034#FE62','(52.123456) can0 00000034#0D',
    '(52.123456) can0 025#R8','(52.123456) can0 071##10A0B','(52.123456) can0 20000001#AB',
  ]) expect(traceLine(parseLine(line)!)).toBe(line);
  const {frames,invalid}=parseTrace('(2.2) can0 205#f3\nX\n(1.1) can1 011#\n(1.3) can1 801#da');
  expect(frames.map(f=>f.us)).toEqual([1100000,2200000]);
  expect(invalid).toBe(2);
  expect(()=>parseTrace('wrong')).toThrow();
});

test('ring buffer keeps the latest frames independently from frozen samples',()=>{
  const trace=new Trace(2);
  const f=parseLine('(1.0) can1 205#AB')!;
  trace.add(f,0);const before=trace.snapshot(5);
  trace.add({...f,us:f.us+1000},100);
  trace.add({...f,us:f.us+2000},200);
  expect(trace.frames().map(r=>r.us)).toEqual([1001000,1002000]);
  expect(trace.series(frameKey(f))).toEqual(trace.frames());
  expect(before.readings[0].count).toBe(1);
  expect(trace.snapshot(300).readings[0].hz).toBe(1000);
  expect(validPacket({seq:1,rows:[f],dropped:0,invalid:0},1)).toBe(false);
  expect(validBatch({cursor:5,dropped:1,rows:[f]},3)).toBe(true);
  expect(validBatch({cursor:5,dropped:0,rows:[f]},3)).toBe(false);
  expect(validBatch({cursor:5,dropped:0,rows:[f]},0)).toBe(false);
});

test('matches motor feedback by exact bus, address, DLC, motor id and protocol',()=>{
  const model={name:'fixture',protocol:'float_velocity',parameters:{position_range_rad:12,velocity_range_rad_s:10,torque_range_nm:5}} as unknown as DeviceModel;
  const motor={bus:'can0',id:2,name:'sample',model:'fixture',joint:'elbow',feedback:{master_id:18,position_range_rad:6}};
  const robot={motors:[motor]} as Definition;
  const list=bindings(robot,[model]);
  const frame=parseLine('(1.1) can0 012#12FFFF800800182A')!;
  const link=identify(frame,list)!;
  expect(link.motor.name).toBe('sample');
  expect(link.decode(frame)[0].value).toBe(6);
  for(const changes of [{bus:'can1'},{id:2},{data:'1300000000000000'},{ext:true},{fd:true},{data:'12'}])
    expect(identify({...frame,...changes},list)).toBeUndefined();
  expect(identify(frame,[...list,...list])).toBeUndefined();
});

test('NUC endpoints are fixed WSS addresses and mounts are scoped to account and definition',()=>{
  expect(validHost('192.168.2.12')).toBe(true);
  expect(validHost('nuc.test.local')).toBe(true);
  expect(validHost('https://host/path')).toBe(false);
  expect(validHost('user@host')).toBe(false);
  expect(agentURL({host:'nuc.test',user:'robot',port:17904,id:'a',revision:'r',name:'a'})).toBe('wss://nuc.test:17904/v1/session');
  expect(mountKey(accountScope(12),'heavy:1')).not.toEqual(mountKey(accountScope(13),'heavy:1'));
});
