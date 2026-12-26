// Real Webots + editor verification. Uses only a dedicated infantry runtime on 17902.
import {firefox,expect} from '@playwright/test';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const backend=process.env.ARENA_SIM_URL||'http://127.0.0.1:17902';
const root=process.env.ARENA_SIM_EVIDENCE||await readFile('/tmp/arena-infantry-editor-path','utf8');
const api=async resource=>{const response=await fetch(backend+'/api/v1/'+resource);assert(response.ok);return response.json();};
assert.equal((await api('project')).id,'infantry');
assert.equal(new URL(backend).port,'17902','Use only the dedicated verification service');
assert(root.startsWith('/tmp/arena-infantry-editor-'));
assert(['configured','stopped'].includes((await api('status')).scene.phase));
const initial=await api('project/scenes/ordinary');
const reset=await fetch(backend+'/api/v1/project/scenes/ordinary',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:initial.revision,document:{id:'infantry-ordinary',world:initial.document.world,robots:[{id:'infantry-1',template:'infantry',model_revision:(await api('project')).templates[0].model_revision,translation_m:[-2,-2,.02],yaw_rad:0,programs:['roboctrl']}]}})});
assert(reset.ok);
const browser=await firefox.launch({headless:true});
const report={passed:false,competition_enabled:false,appearance_triangles:2075533,runs:[],native_unlocked:false};
async function evidence(expected){
 const status=await api('status');assert.equal(status.scene.phase,'running');assert.equal(status.scene.competition_enabled,false);assert(status.scene.physics_running);
 const generation=status.scene.robots[0].isolation.generation;
 const worldPath=path.join(root,'state',status.scene.id,generation,'webots/worlds/arena.wbt');
 const world=await readFile(worldPath,'utf8');
 const nodes=[...world.matchAll(/DEF (\w+) Infantry \{\s*translation ([^\n]+)\s*rotation 0 0 1 ([^\n]+)\s*name "([^"]+)"\s*controller "arena-webots"\s*controllerArgs \[ "([^"]+)" \]/g)];
 assert.equal(nodes.length,expected.length);
 const document=await api('project/scenes/ordinary');
 const source=await readFile('../assets/simulation/infantry/1.0.2/worlds/ordinary.wbt','utf8');
 const normalized=world.replace(/^EXTERNPROTO .*\n/gm,'').replace('physics "arena_contacts"','').replace(/\s+/g,' ').trim();
 assert(normalized.startsWith(source.replace(/\s+/g,' ').trim()),'generated world must preserve source map apart from contact hook and robot declarations');
 assert(document.document.world?.fingerprint,'scene revision must include world');
 const rendered=await readFile('./public'+document.document.world.mesh_url);
 const collision=await readFile(path.join(path.dirname(worldPath),'../assets/field/dd526f5a53200a0a8cb1/field-collision.stl'));
 assert(rendered.equals(await readFile('../assets/simulation/infantry/1.0.2/assets/field/dd526f5a53200a0a8cb1/field.stl')),'editor must preserve source visual mesh');assert(collision.equals(await readFile('../assets/simulation/infantry/1.0.2/assets/field/dd526f5a53200a0a8cb1/field-collision.stl')),'Webots must use reviewed separate collision mesh');
 const robots=[];
 for(const target of expected){
  const node=nodes.find(n=>n[4]===target.id);assert(node);assert.deepEqual(node[2].trim().split(/\s+/).map(Number),target.position);assert.equal(Number(node[3]),target.yaw);
  const settings=JSON.parse(await readFile(node[5],'utf8'));
  const physical=JSON.parse(await readFile(settings.diagnostic,'utf8'));
  const ageMs=Number(process.hrtime.bigint()-BigInt(physical.sample_monotonic_ns))/1e6;
  assert(ageMs>=0&&ageMs<500,`stale physical sample ${ageMs}ms`);
  assert(physical.position_m&&Math.hypot(physical.position_m[0]-target.position[0],physical.position_m[1]-target.position[1])<.2,`unexpected GPS ${JSON.stringify(physical.position_m)}`);
  const robot=status.scene.robots.find(r=>r.instance_id===target.id);assert(robot.devices_ready);assert(robot.programs_running);
  robots.push({id:target.id,configured_position:target.position,configured_yaw:target.yaw,physical_position:physical.position_m,sample_age_ms:ageMs,sequence:physical.sequence,simulation_time_s:physical.simulation_time_s,namespaces:robot.isolation.namespaces,programs:robot.programs.map(p=>({id:p.id,phase:p.phase}))});
 }
 return {generation,world:worldPath,world_resource:document.document.world,source_visual_bytes_preserved:true,separate_collision_bytes_verified:true,robots};
}
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000}});
 await page.route('**/api/v1/**',async route=>{const response=await route.fetch({url:backend+new URL(route.request().url()).pathname});await route.fulfill({response});});
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByRole('button',{name:'infantry-1',exact:true}).click();
 async function pose(position,yaw){for(const [i,axis]of ['X','Y','Z'].entries())await page.getByLabel(axis+' 位置（米）',{exact:true}).fill(String(position[i]));await page.getByLabel('朝向（弧度）',{exact:true}).fill(String(yaw));}
 async function run(expected){
  await page.getByRole('button',{name:'启动 Webots',exact:true}).click();
  await expect.poll(async()=>{const s=await api('status');if(s.scene.phase==='failed')throw Error(JSON.stringify(s.scene));return s.scene.phase;},{timeout:120000,intervals:[250,500]}).toBe('running');
  // Verify the environment survives the old Tokio blocking-thread retirement interval.
  const until=Date.now()+12000;
  while(Date.now()<until){assert.equal((await api('status')).scene.phase,'running');await new Promise(resolve=>setTimeout(resolve,500));}
  const result=await evidence(expected);report.runs.push(result);console.log(JSON.stringify(result));
  const doc=await api('project/scenes/ordinary');assert.equal((await api('project')).loaded_revision,doc.revision);
  await page.screenshot({path:path.join(root,`editor-run-${report.runs.length}.png`)});
  await page.getByRole('button',{name:'停止 Webots',exact:true}).click();await expect.poll(async()=>(await api('status')).scene.phase,{timeout:10000}).toBe('stopped');
 }
 const first={id:'infantry-1',position:[-3,-1,.02],yaw:.4};await pose(first.position,first.yaw);await run([first]);
 await page.getByRole('button',{name:'infantry-1',exact:true}).click();const next={id:'infantry-1',position:[-2,-2,.02],yaw:-.7};await pose(next.position,next.yaw);
 await page.getByRole('button',{name:'添加',exact:true}).click();
 await page.getByRole('menuitem',{name:'机器人',exact:true}).click();
 await page.getByRole('menu',{name:'机器人',exact:true}).locator('[data-entry-id="infantry"]').click();
 await page.getByLabel('实例标识',{exact:true}).fill('infantry-2');const second={id:'infantry-2',position:[2,2,.02],yaw:1.2};await pose(second.position,second.yaw);await run([next,second]);
 assert.notEqual(report.runs[0].generation,report.runs[1].generation);
 // Linux may recycle namespace inode numbers after a complete stop; generation is the run identity.
 assert.notEqual(report.runs[1].robots[0].namespaces.net,report.runs[1].robots[1].namespaces.net);
 report.passed=true;
}finally{
 await writeFile(path.join(root,'editor-verification.json'),JSON.stringify(report,null,2));
 await fetch(backend+'/api/v1/scene/stop',{method:'POST'}).catch(()=>{});
 await browser.close();
}
