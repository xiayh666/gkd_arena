import * as Effect from 'effect/Effect';
import {expect, test} from 'vitest';
import {WorkspaceTransport} from '@/core/http';
import {run} from '@/core/tasks';
import {isProgramDraft, isVariantDraft, programRepository, variantRepository} from '@/robots/repository';

const program = {
  id:'control', purpose:'control', execution:{kind:'native'}, command:null, interfaces:[], depends_on:[],
  critical:true, restart:{mode:'never'}, ready_file:null, startup_timeout_ms:3000,
  native_launch:{executable:'/opt/control', configuration:null, arguments:['--example']},
};
const doc = (changes: object) => ({revision:'a', programs:[{...program, ...changes}]});
const read = (body: unknown) => run(Effect.provideService(programRepository('x').read,
  WorkspaceTransport, {send:async () => Response.json(body)}));

test('a restored program has complete launch options and valid file mappings', async () => {
  const valid = doc({files:[{source:'/data/x', target:'/work/x'}]});
  expect(isProgramDraft(valid)).toBe(true);
  await expect(read(valid)).resolves.toEqual(valid);
  for (const invalid of [doc({native_launch:{executable:'/opt/control', configuration:null}}),
    doc({files:[{source:'/data/x', target:null}]})]) {
    expect(isProgramDraft(invalid)).toBe(false);
    await expect(read(invalid)).rejects.toMatchObject({_tag:'InvalidResponse'});
  }
});

test('unfinished numeric input may be recovered locally but cannot be accepted as a server revision', async () => {
  const unfinished = doc({startup_timeout_ms:1.5});
  expect(isProgramDraft(unfinished)).toBe(true);
  await expect(read(unfinished)).rejects.toMatchObject({_tag:'InvalidResponse'});
});

test('assembly reads retain extensions and reject unsafe nested interface and component records', async () => {
  const spec = {name:'custom', colors:{}, motors:{},
    entries:{bracket:{name:'bracket', kind:'component', extension:42}},
    interfaces:{can:[], serial:[], network:[], programs:{}, components:{}}};
  const variant = {id:'custom', prototype:'custom.proto', visual:null, revision:'a', spec};
  const load = (value: unknown) => run(Effect.provideService(variantRepository('x').read,
    WorkspaceTransport, {send:async () => Response.json([value])}));
  expect(isVariantDraft(variant)).toBe(true);
  await expect(load(variant)).resolves.toEqual([variant]);
  const motor = {name:'axis', model:'DM_J4310', bus:'can0', id:1, joint:'axis', ratio:1, direction:1, encoder_offset_rad:0};
  for (const malformed of [{entries:{bad:null}}, {interfaces:{...spec.interfaces, can:null}},
    {motor_drives:{axis:{control_mode:'unknown'}}},
    {entries:{axis:{name:'axis', kind:'component', component_type:'motor', motor:{
      ...motor, drive:{control_mode:'velocity', servo:{velocity_kp:'1'}},
    }}}},
    {entries:{camera:{name:'camera',kind:'component',camera:{mount:null}}}}]) {
    const invalid = {...variant, spec:{...spec, ...malformed}};
    expect(isVariantDraft(invalid)).toBe(false);
    await expect(load(invalid)).rejects.toMatchObject({_tag:'InvalidResponse'});
  }
});

test('Heavy revisions can load and save without a standalone poster while invalid visual fields are rejected', async () => {
  const visual = {url:'/assets/robots/arm.glb', triangles:120, up_axis:'Z', nodes:['base'], model_revision:'geometry'};
  const spec = {name:'Arm', colors:{}, motors:{}, parts:{motor:['base']}};
  const variant = {id:'copy', prototype:'assembly.proto', revision:'snapshot', visual, spec};
  const repo = variantRepository('heavy:1.0.7');
  const read = (value:unknown) => run(Effect.provideService(repo.read, WorkspaceTransport,
    {send:async () => Response.json([{...variant, id:'default'}, value])}));
  const withPoster = {...variant, visual:{...visual, poster:'preview.webp'}};
  await expect(read(withPoster)).resolves.toEqual([{...variant, id:'default'}, withPoster]);
  await expect(run(Effect.provideService(repo.save('copy', null, spec), WorkspaceTransport,
    {send:async () => Response.json(variant)}))).resolves.toEqual(variant);
  for (const fields of [{poster:1}, {url:null}, {nodes:[42]}, {triangles:'120'}]) {
    await expect(read({...variant, visual:{...visual, ...fields}})).rejects.toMatchObject({_tag:'InvalidResponse'});
  }
});
