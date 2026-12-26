// Dedicated 17902 editor -> Webots initial-world check; no live pose synchronization.
import {firefox,expect} from '@playwright/test';
import {readFile,writeFile,stat} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const backend='http://127.0.0.1:17902';
const root=(await readFile('/tmp/arena-infantry-editor-path','utf8')).trim();
const api=async resource=>{const r=await fetch(backend+'/api/v1/'+resource);assert(r.ok);return r.json();};
const initial=await api('project/scenes/ordinary');
assert(['configured','stopped'].includes((await api('status')).scene.phase));
const reset=await fetch(backend+'/api/v1/project/scenes/ordinary',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:initial.revision,document:{id:'infantry-ordinary',world:initial.document.world,robots:[{id:'infantry-1',template:'infantry',model_revision:(await api('project')).templates[0].model_revision,translation_m:[-2,-2,.02],yaw_rad:0,programs:['roboctrl']}]}})});
assert(reset.ok,await reset.text());
const report={passed:false,scope:'initial scene generation and one-time Webots pose verification; no sustained feedback/force claim',runs:[],live_pose_requests:0};
const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000}});
 await page.route('**/api/v1/**',async route=>{if(new URL(route.request().url()).pathname==='/api/v1/scene/state')report.live_pose_requests++;
 const response=await route.fetch({url:backend+new URL(route.request().url()).pathname});await route.fulfill({response});});
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByRole('button',{name:'infantry-1',exact:true}).click();
 async function pose(position,yaw){for(const [i,axis]of ['X','Y','Z'].entries())await page.getByLabel(axis+' 位置（米）',{exact:true}).fill(String(position[i]));await page.getByLabel('朝向（弧度）',{exact:true}).fill(String(yaw));}
 async function run(expected){
  await page.getByRole('button',{name:'启动 Webots',exact:true}).click();
  await expect.poll(async()=>{const s=await api('status');if(s.scene.phase==='failed')throw Error(JSON.stringify(s.scene));return s.scene.phase;},{timeout:120000,intervals:[250,500]}).toBe('running');
  const status=await api('status');const generation=status.scene.robots[0].isolation.generation;
  const worldPath=path.join(root,'state',status.scene.id,generation,'webots/worlds/arena.wbt');
  const world=await readFile(worldPath,'utf8');
  const proto=path.resolve('../assets/robots/infantry/model/Infantry.proto');
  assert(world.includes('EXTERNPROTO '+JSON.stringify(proto)),'must load authoritative editor PROTO');
  assert(!world.includes('GkdInfantryDrive.proto'),'must not instantiate legacy prototype');
  const model=JSON.parse(await readFile(proto.replace(/\.proto$/,'.editor.json'),'utf8'));

  const source=await readFile('../assets/simulation/infantry/1.0.2/worlds/ordinary.wbt','utf8');
  assert(world.replace(/^EXTERNPROTO .*\n/gm,'').replace('physics "arena_contacts"','').replace(/\s+/g,' ').trim().startsWith(source.replace(/\s+/g,' ').trim()));
  const document=await api('project/scenes/ordinary');
  assert.equal((await api('project')).loaded_revision,document.revision);
  const visual=await readFile('public'+document.document.world.mesh_url);
  const collision=await readFile(path.join(path.dirname(worldPath),'../assets/field/dd526f5a53200a0a8cb1/field-collision.stl'));assert(visual.equals(await readFile('../assets/simulation/infantry/1.0.2/assets/field/dd526f5a53200a0a8cb1/field.stl')));assert(collision.equals(await readFile('../assets/simulation/infantry/1.0.2/assets/field/dd526f5a53200a0a8cb1/field-collision.stl')));
  const nodes=[...world.matchAll(/Infantry \{\s*translation ([^\n]+)\s*rotation 0 0 1 ([^\n]+)\s*name "([^"]+)"\s*controller "arena-webots"\s*controllerArgs \[ "([^"]+)" \]/g)];
  assert.equal(nodes.length,expected.length);
  const robots=[];
  for(const target of expected){const node=nodes.find(n=>n[3]===target.id);assert(node);assert.deepEqual(node[1].trim().split(/\s+/).map(Number),target.position);assert.equal(Number(node[2]),target.yaw);
   const settings=JSON.parse(await readFile(node[4],'utf8'));
   const initialPath=settings.diagnostic.replace(/\.json$/,'.initial.json');
   const observed=JSON.parse(await readFile(initialPath,'utf8'));
   for(let i=0;i<3;i++)assert(Math.abs(observed.translation_m[i]-target.position[i])<1e-6);
   const c=Math.cos(target.yaw),s=Math.sin(target.yaw),rotation=[c,-s,0,s,c,0,0,0,1];
   for(let i=0;i<9;i++)assert(Math.abs(observed.rotation[i]-rotation[i])<1e-6);
   const before=await stat(initialPath);await new Promise(r=>setTimeout(r,200));const after=await stat(initialPath);assert.equal(before.mtimeMs,after.mtimeMs);
   robots.push({id:target.id,configured:target,observed_initial:observed,initial_snapshot_written_once:true});
  }
  report.runs.push({generation,revision:document.revision,world:document.document.world,prototype:proto,model_revision:model.model_revision,preview:model.visual.url,source_visual_bytes_preserved:true,separate_collision_bytes_verified:true,robots});
  await page.screenshot({path:path.join(root,`initial-world-${report.runs.length}.png`)});
  await page.getByRole('button',{name:'停止 Webots',exact:true}).click();await expect.poll(async()=>(await api('status')).scene.phase,{timeout:10000}).toBe('stopped');
 }
 const first={id:'infantry-1',position:[-3,-1,.02],yaw:.4};await pose(first.position,first.yaw);await run([first]);
 await page.getByRole('button',{name:'infantry-1',exact:true}).click();const next={id:'infantry-1',position:[-2,-2,.02],yaw:-.7};await pose(next.position,next.yaw);
 await page.getByRole('button',{name:'添加',exact:true}).click();
 await page.getByRole('menuitem',{name:'机器人',exact:true}).click();
 await page.getByRole('menu',{name:'机器人',exact:true}).locator('[data-entry-id="infantry"]').click();
 await page.getByLabel('实例标识',{exact:true}).fill('infantry-2');const second={id:'infantry-2',position:[2,2,.02],yaw:1.2};await pose(second.position,second.yaw);await run([next,second]);
 assert.notEqual(report.runs[0].generation,report.runs[1].generation);assert.notEqual(report.runs[0].revision,report.runs[1].revision);assert.equal(report.live_pose_requests,0);report.passed=true;
 console.log(JSON.stringify(report,null,2));
}finally{await fetch(backend+'/api/v1/scene/stop',{method:'POST'}).catch(()=>{});await browser.close();await writeFile(path.join(root,'initial-world-verification.json'),JSON.stringify(report,null,2));}
