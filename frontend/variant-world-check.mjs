// Dedicated local fixture only: verifies actual Webots initial model/configuration, not force.
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
const root=(await readFile('/tmp/arena-variants-verify-path','utf8')).trim();assert(root.startsWith('/tmp/arena-variants-verify-'));
const base='http://127.0.0.1:17902/api/v1/';
const api=async(p,body,method='POST')=>{const r=await fetch(base+p,body===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});assert(r.ok,await r.clone().text());return r.json();};
const wait=async test=>{const end=Date.now()+120000;while(Date.now()<end){const value=await test();if(value)return value;await new Promise(r=>setTimeout(r,500));}throw Error('verification timeout');};
const report={passed:false,scope:'actual Webots PROTO, controller hardware and one-time initial pose; no force/stability claim'};
try{
 const variants=await api('definitions/infantry:1.0.3/variants');const variant=variants.at(-1);assert.equal(variant.spec.motors.left_front_motor,'DJI_M2006');
 const workspace=await api('project');const template=workspace.templates.find(t=>t.variant_id===variant.id&&t.is_current);assert(template);
 const scene=await api('project/scenes/variant-verification');scene.document.robots[0].template=template.key;scene.document.robots[0].model_revision=template.model_revision;
 const saved=await api('project/scenes/variant-verification',{revision:scene.revision,document:scene.document},'PUT');
 await api('project/scenes/variant-verification/load',{revision:saved.revision});
 await api('scene/start',{});
 const status=await wait(async()=>{const s=await api('status');if(s.scene.phase==='failed')throw Error(JSON.stringify(s.scene));return s.scene.phase==='running'?s:null;});
 const generation=status.scene.robots[0].isolation.generation;
 const worldPath=path.join(root,'state',status.scene.id,generation,'webots/worlds/arena.wbt');const world=await readFile(worldPath,'utf8');
 const proto=path.join(root,'model',variant.prototype);assert(world.includes('EXTERNPROTO '+JSON.stringify(proto)));assert(!world.includes('GkdInfantryDrive.proto'));
 const controllerPath=world.match(/controllerArgs \[ "([^"]+)" \]/)?.[1];assert(controllerPath);
 const controller=JSON.parse(await readFile(controllerPath,'utf8'));const motor=controller.definition.devices.motors.find(m=>m.name==='left_front_motor');assert.equal(motor.model,'DJI_M2006');
 const initial=JSON.parse(await readFile(controller.diagnostic.replace(/\.json$/,'.initial.json'),'utf8'));const expected=saved.document.robots[0];for(let i=0;i<3;i++)assert(Math.abs(initial.translation_m[i]-expected.translation_m[i])<1e-6);
 const protoText=await readFile(proto,'utf8');assert(protoText.includes('baseColor 0.6274509803921569 0 0.12549019607843137'));
 const preview=JSON.parse(await readFile(proto.replace(/\.proto$/,'.editor.json'),'utf8'));assert.equal(preview.model_revision,expected.model_revision);assert.equal(preview.visual.url,variant.visual.url);
 report.passed=true;Object.assign(report,{generation,prototype:proto,model_revision:preview.model_revision,preview:preview.visual.url,motor:{name:motor.name,model:motor.model},initial_pose:initial,default_source_unchanged:!(await readFile(root+'/model/Infantry.proto','utf8')).includes('baseColor 0.6274509803921569 0 0.12549019607843137')});
 console.log(JSON.stringify(report,null,2));
}finally{await api('scene/stop',{}).catch(()=>{});await wait(async()=>(await api('status')).scene.phase==='stopped').catch(()=>{});await writeFile(root+'/webots-verification.json',JSON.stringify(report,null,2));}
