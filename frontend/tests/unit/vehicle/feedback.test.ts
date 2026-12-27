import {expect,test} from 'vitest';
import type {Definition,DeviceModel} from '@/api';
import {traceLine,type Frame} from '@/vehicle/can';
import {bindings,commandFields,damiaoStatus,identify,motorFrame} from '@/vehicle/feedback';
import {MotorTrace} from '@/vehicle/motorTrace';

const model:DeviceModel={
  name:'DM_J4310',protocol:'float_velocity',command_mode:'velocity',command_limit:2,reduction:1,
  torque_nm_at_limit:null,parameter_source:'fixture',
  parameters:{command_base:0x200,position_range_rad:12.5,velocity_range_rad_s:30,torque_range_nm:10},
};
const motor={model:model.name,name:'arm',bus:'can0',joint:'arm_left_elbow',id:3,
  feedback:{master_id:0x15,position_range_rad:18,velocity_range_rad_s:45}};
const list=bindings({motors:[motor]} as Definition,[model]);
const [link]=list;
const frame=(id:number,data:string,us=5000):Frame=>({id,data,bus:motor.bus,us});
const feedback=frame(0x15,'13FFFF000FFF2132');

test('feedback uses output shaft ranges, high status nibble and separate temperatures',()=>{
  expect(identify(feedback,list)).toBe(link);
  expect(link.decode(feedback).map(({name,value,unit})=>[name,value,unit])).toEqual([
    ['电机位置',18,'rad'],['角速度',-45,'rad/s'],['反馈力矩',10,'N·m'],
    ['MOS 温度',33,'°C'],['线圈温度',50,'°C'],['状态码',1,''],
  ]);
  const negative=frame(0x15,'030000FFF000191A');
  expect(link.decode(negative).slice(0,3).map(s=>s.value)).toEqual([-18,45,-10]);
  for(const [nibble,label] of Object.entries({
    '0':'失能','1':'使能','3':'输出轴校准异常','4':'传感器输出异常','5':'电机编码器校准异常',
    '8':'过压','9':'欠压',A:'过流',B:'MOS 过温',C:'线圈过温',D:'通信丢失',E:'过载',F:'未知状态 0xF',
  }))expect(damiaoStatus(frame(0x15,nibble+feedback.data.slice(1)))).toBe(label);
  for(const data of ['1300330A01000000','B300550A01000000','0301550A01000000','0300338008001A1B','0300558008001A1B'])
    expect(identify(frame(0x15,data),list)).toBe(link);
});

test.each([
  [3,'7FFF800000000800','mit'],
  [0x103,'0000803F0000C03F','position_velocity'],
  [0x203,'000000BF','velocity'],
  [0x303,'000080BFC8001027','position_force'],
] as const)('distinguishes motion on standard ID %i from feedback and system commands',(id,data,mode)=>{
  const command=frame(id,data);
  expect(motorFrame(command,list)).toEqual({kind:'command',link,mode});
  expect(identify(command,list)).toBeUndefined();
  for(const op of ['FB','FC','FD','FE'])expect(motorFrame(frame(id,'FFFFFFFFFFFFFF'+op),list)).toBeUndefined();
  for(const patch of [{bus:'can1'},{id:id+1},{fd:true},{ext:true},{err:true},{rtr:true},{data:'GGGGGGGG'},{data:'0000'}])
    expect(motorFrame({...command,...patch},list)).toBeUndefined();
  expect(motorFrame(command,[link,link])).toBeUndefined();
});

test('rejects non-finite little-endian floats and unsigned address or length mismatches',()=>{
  for(const f of [
    frame(3,'00000000'),frame(0x103,'0000803F'),frame(0x203,'0000803F0000803F'),
    frame(0x203,'000080FF'),frame(0x103,'0000803F0000C07F'),frame(0x303,'0000807F00000000'),
    frame(0x403,'0000000000000000'),
  ])expect(motorFrame(f,list)).toBeUndefined();
  const collision=bindings({motors:[{...motor,feedback:{master_id:3}}]} as Definition,[model]);
  expect(motorFrame({...feedback,id:3},collision)).toBeUndefined();
});

test('motion command fields are wire targets, including uncapped setpoints and normalized current',()=>{
  function fields(f:Frame){
    const match=motorFrame(f,list);
    expect(identify(f,list)).toBeUndefined();
    if(match?.kind!=='command')throw Error('expected command');
    return commandFields(f,match).map(s=>[s.name,s.value,s.unit]);
  }
  expect(motorFrame(frame(3,'FFFFFFFFFFFFFFFF'),list)?.kind).toBe('command');
  expect(fields(frame(3,'0000FFFFFF000FFF'))).toEqual([
    ['目标位置',-18,'rad'],['目标速度',45,'rad/s'],['指令 Kp',500,''],['指令 Kd',0,''],['前馈力矩',10,'N·m'],
  ]);
  expect(fields(frame(0x103,'0000803F0000C03F'))).toEqual([['目标位置',1,'rad'],['指令限速',1.5,'rad/s']]);
  expect(fields(frame(0x203,'000020C1'))).toEqual([['目标速度',-10,'rad/s']]);
  expect(fields(frame(0x303,'000080BFC8008813'))).toEqual([
    ['目标位置',-1,'rad'],['指令限速',2,'rad/s'],['电流上限指令',50,'%'],
  ]);
});

test('register traffic cannot replace feedback, refresh it, or add spikes to its physical series',()=>{
  const trace=new MotorTrace(list);
  const request=frame(0x7ff,'0300330A',6000);
  const reply=frame(0x15,'0300330A02000000',7000);
  trace.add(feedback,0);
  const frozen=trace.snapshot(0);
  trace.add(request,2000);
  trace.add(reply,2001);
  const snapshot=trace.snapshot(2001);
  expect(snapshot.motors.get(link)).toMatchObject({feedback:{frame:feedback,seen:0},modeReply:{mode:'position_velocity',seen:2001},reply});
  expect(frozen.motors.get(link)?.reply).toBeUndefined();
  const raw=snapshot.readings.find(r=>r.frame.id===0x15)!;
  expect(raw.frame).toBe(reply);
  expect(trace.series(raw.key).filter(f=>identify(f,list))).toEqual([feedback]);
  expect(trace.frames().map(traceLine)).toEqual([feedback,request,reply].map(traceLine));
  expect(identify(reply,list)).toBeUndefined();
  const write=frame(0x7ff,'0300550A04000000',8000);
  trace.add(write,2002);
  trace.add({...write,id:0x15,us:9000},2003);
  expect(trace.snapshot(2003).motors.get(link)).toMatchObject({feedback:{seen:0},modeReply:{mode:'position_force'}});
});

test('unpaired and ambiguous replies stay raw, including old, modified and cross-bus responses',()=>{
  const request=frame(0x7ff,'0300330A00000000',0);
  const reply=frame(0x15,'0300330A01000000');
  for(const [tx,rx] of [
    [undefined,reply],[{...request,bus:'can1'},reply],[{...request,ext:true},reply],
    [{...request,us:7000},reply],[request,{...reply,us:100001}],
    [frame(0x7ff,'03003308'),reply],[frame(0x7ff,'0300550A02000000'),frame(0x15,'0300550A01000000')],
  ] as const){
    const trace=new MotorTrace(list);
    if(tx)trace.add(tx,0);
    trace.add(rx,5);
    expect(trace.snapshot(5).motors.get(link)).toBeUndefined();
    expect(trace.frames().at(-1)).toBe(rx);
  }
  const trace=new MotorTrace(list);
  trace.add(request,0);
  trace.add(reply,5);
  trace.add({...reply,data:'0300330A04000000',us:6000},6);
  expect(trace.snapshot(6).motors.get(link)?.modeReply).toMatchObject({mode:'mit',seen:5});
  trace.add({...request,us:7000},7);
  trace.add({...reply,data:'0300330A01000100',us:8000},8);
  expect(trace.snapshot(8).motors.get(link)?.modeReply).toBeUndefined();
  expect(trace.snapshot(8).motors.get(link)?.feedback).toBeUndefined();
});

test('J6006 and DJI retain independent layouts even at a Damiao command address',()=>{
  const legacy={...model,name:'J6006',parameters:{...model.parameters,command_base:0,torque_range_nm:20}};
  const dji={...model,name:'DJI_M3508',protocol:'dji_grouped',parameters:{feedback_base:512,command_ids:[512,511]}};
  const mapping=bindings({motors:[
    {...motor,model:legacy.name,bus:'can1'}, {...motor,model:dji.name,name:'wheel',joint:'wheel_1'},
    motor,
  ]} as Definition,[legacy,dji,model]);
  const j={...frame(0x15,'0300330A00000000'),bus:'can1'};
  expect(identify(j,mapping)?.motor.model).toBe('J6006');
  expect(motorFrame({...j,id:3},mapping)).toBeUndefined();
  const wheel=frame(0x203,'000AFFF600022100');
  expect(identify(wheel,mapping)?.decode(wheel).map(s=>s.value)).toEqual([10,-10,2,33]);
  expect(motorFrame(frame(0x203,'0000803F'),mapping)).toMatchObject({kind:'command',mode:'velocity'});
  expect(identify(frame(0x203,'FFFFFFFFFFFFFFFC'),mapping)).toBeUndefined();
  expect(identify(frame(0x203,'FFFFFFFFFFFFFFFD'),mapping)).toBeUndefined();
  const group=bindings({motors:[{...motor,model:dji.name},{...motor,feedback:{master_id:512}}]} as Definition,[dji,model]);
  expect(identify({...feedback,id:512},group)).toBeUndefined();
});
