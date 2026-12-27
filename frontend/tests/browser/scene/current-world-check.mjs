// Map/instance consistency check; does not claim native force or sustained feedback.
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
const base='http://127.0.0.1:17902/api/v1/';
const root=(await readFile('/tmp/arena-infantry-editor-path','utf8')).trim();
const get=async key=>{const r=await fetch(base+key);assert(r.ok);return r.json();};
const post=async(key,body)=>{const r=await fetch(base+key,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});assert(r.ok,await r.text());};
const report={passed:false,scope:'world geometry and configured robot instances; not force or sustained feedback'};
try{
 const doc=await get('project/scenes/ordinary');
 await post('project/scenes/ordinary/load',{revision:doc.revision});
 await post('scene/start');
 let status;
 for(let i=0;i<240;i++){status=await get('status');if(status.scene.phase==='running')break;assert(status.scene.phase!=='failed');await new Promise(r=>setTimeout(r,500));}
 assert.equal(status.scene.phase,'running');
 const generation=status.scene.robots[0].isolation.generation;
 const worldPath=path.join(root,'state',status.scene.id,generation,'webots/worlds/arena.wbt');
 const world=await readFile(worldPath,'utf8');
 const source=await readFile('assets/simulation/infantry/1.0.2/worlds/ordinary.wbt','utf8');
 const normalized=world.replace(/^EXTERNPROTO .*\n/gm,'').replace('physics "arena_contacts"','').replace(/\s+/g,' ').trim();
 assert(normalized.startsWith(source.replace(/\s+/g,' ').trim()));
 const visual=await readFile('frontend/public'+doc.document.world.mesh_url);
 const collision=await readFile(path.join(path.dirname(worldPath),'../assets/field/dd526f5a53200a0a8cb1/field-collision.stl'));
 assert(visual.equals(await readFile('assets/simulation/infantry/1.0.2/assets/field/dd526f5a53200a0a8cb1/field.stl')));assert(collision.equals(await readFile('assets/simulation/infantry/1.0.2/assets/field/dd526f5a53200a0a8cb1/field-collision.stl')));
 const nodes=[...world.matchAll(/Infantry \{\s*translation ([^\n]+)\s*rotation 0 0 1 ([^\n]+)\s*name "([^"]+)"/g)];
 assert.equal(nodes.length,doc.document.robots.length);
 for(const robot of doc.document.robots){const n=nodes.find(n=>n[3]===robot.id);assert(n);assert.deepEqual(n[1].trim().split(/\s+/).map(Number),robot.translation_m);assert(Math.abs(Number(n[2])-robot.yaw_rad)<1e-9,`unexpected yaw for ${robot.id}`);}
 assert.equal((await get('project')).loaded_revision,doc.revision);
 Object.assign(report,{passed:true,world:doc.document.world,revision:doc.revision,robot_count:nodes.length,map_bytes:visual.length,generated_world:worldPath,physics_running_at_check:status.scene.physics_running});
 console.log(JSON.stringify(report,null,2));
}finally{await post('scene/stop').catch(()=>{});await writeFile('/tmp/arena-current-world-verification.json',JSON.stringify(report,null,2));}
