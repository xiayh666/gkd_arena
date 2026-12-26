import {expect,test} from 'vitest';
import schemas from '../../../../crates/arena-devices/src/profile_schema.json';
import models from '../../../../crates/arena-devices/src/models.json';
import {modelErrors,type ProtocolSchema} from '@/devices/device-models';
// 所有内置型号可通过类型表单校验，不把实例标定混进型号。
test('all built-in profiles pass schema validation',()=>{for(const model of models)expect(modelErrors(model,schemas.find(s=>s.id===model.protocol) as ProtocolSchema,JSON.stringify(model.parameters))).toEqual({});});
// 单字段范围之外还校验分组数量及收发地址上界。
test('rejects grouped CAN span and count mismatches',()=>{const model={...models[0],parameters:{...models[0].parameters,command_ids:[512],feedback_base:2047}};expect(modelErrors(model,schemas[0] as ProtocolSchema,JSON.stringify(model.parameters))).toMatchObject({command_ids:expect.any(String),feedback_base:expect.any(String)});});
