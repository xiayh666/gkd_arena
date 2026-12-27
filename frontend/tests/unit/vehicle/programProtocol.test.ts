import {expect,test} from 'vitest';
import {decodeProgramEvent,programCatalog,validProgramMessage} from '@/vehicle/programProtocol';

const release={id:'heavyctrl',version:'1.2.3',arch:'amd64' as const,size:10,
  sha256:'a'.repeat(64),signer:'b'.repeat(32),signature:'c'.repeat(128)};
const installed={...release,installedAt:'2026-12-27T12:00:00Z',active:true,previous:false};

test('program protocol rejects unknown fields and invalid signatures',()=>{
  expect(validProgramMessage({type:'program.list'})).toBe(true);
  expect(validProgramMessage({type:'program.list',extra:true})).toBe(false);
  expect(validProgramMessage({type:'program.activate',id:'heavyctrl',version:'1.2.3'})).toBe(true);
  expect(validProgramMessage({type:'program.activate',id:'../../x',version:'1.2.3'})).toBe(false);
  expect(programCatalog({schema:1,releases:[release]})).toEqual([release]);
  expect(programCatalog({schema:1,releases:[{...release,sha256:'bad'}]})).toBeUndefined();
});

test('program inventory keeps active and previous markers unambiguous',()=>{
  expect(decodeProgramEvent({type:'program',state:'listed',items:[installed]})).toMatchObject({state:'listed'});
  expect(decodeProgramEvent({type:'program',state:'listed',items:[
    installed,{...installed,version:'1.2.4',active:true},
  ]})).toBeUndefined();
  expect(decodeProgramEvent({type:'program',state:'progress',bytes:10})).toMatchObject({state:'progress',bytes:10});
});

test('a previous version requires a current version for the same program',()=>{
  const previous={...installed,active:false,previous:true};
  expect(decodeProgramEvent({type:'program',state:'listed',items:[previous]})).toBeUndefined();
  expect(decodeProgramEvent({type:'program',state:'listed',items:[
    previous,{...installed,id:'unrelated'},
  ]})).toBeUndefined();
});
