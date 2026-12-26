import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const base=process.env.ARENA_PROJECT_URL||'http://127.0.0.1:17900';
const get=async path=>{const r=await fetch(base+'/api/v1/'+path);assert(r.ok);return r.json();};
// Opening another project must not replace the service's running scene.
const initial=await get('project'),status=await get('status');
assert.equal(status.scene.physics_running,false);
const ordinary=async id=>{
 const project=await get('projects/'+id);
 assert.equal(project.id,id);
 return get('projects/'+id+'/scenes/'+encodeURIComponent(project.loaded_scene));
};
const before=await ordinary('infantry');
const heavy=await get('projects/heavy');
const scene=await ordinary('heavy');
const robot=scene.document.robots.find(r=>r.id==='heavy-1');assert(robot);
const template=heavy.templates.find(t=>t.key===robot.template);
assert.equal(template?.definition_id,'heavy');
assert((robot.programs??template.programs).includes('heavyctrl'));
const browser=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
const report={passed:false,errors:[]};
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000}});page.setDefaultTimeout(90000);page.on('pageerror',e=>report.errors.push(e.message));
 await page.goto(base+'/projects');
 await expect(page.getByRole('button',{name:'heavy',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:/infantry/})).toBeVisible();
 await page.screenshot({path:'/tmp/arena-heavy-projects.png'});
 await page.getByRole('button',{name:'heavy',exact:true}).click();
 await expect(page).toHaveURL(/\/projects\/heavy$/);
 const start=page.getByRole('button',{name:'启动仿真',exact:true});
 await expect(start).toBeVisible();
 await expect(page.getByRole('button',{name:'场景',exact:true})).toHaveText(scene.document.id);
 await expect(page.getByLabel('三维场景画布',{exact:true})).toHaveAttribute('data-ready','true');
 const canvas=page.getByLabel('三维场景画布',{exact:true});
 await expect(canvas).toHaveAttribute('data-model-source',template.visual?.url??/\.glb(?:$|[?#])/);
 await expect(canvas).toHaveAttribute('data-loaded-models',String(scene.document.robots.length));
 await page.getByLabel('层级面板').getByRole('button',{name:'heavy-1',exact:true}).click();
 await page.getByRole('button',{name:'聚焦',exact:true}).click();
 await page.screenshot({path:'/tmp/arena-heavy-project.png'});
 await page.reload();await expect(page).toHaveURL(/\/projects\/heavy$/);await expect(start).toBeVisible();
 assert.deepEqual(await ordinary('infantry'),before);
 assert.deepEqual(await get('project'),initial);
 const after=await get('status');
 assert.equal(after.scene.id,status.scene.id);
 assert.equal(after.scene.physics_running,false);
 assert.deepEqual(report.errors,[]);Object.assign(report,{passed:true,separateProjects:true,infantryUnchanged:true,heavySceneReady:true,physicsStarted:false});
 console.log(JSON.stringify(report));
}finally{await browser.close();await writeFile('/tmp/arena-heavy-project-verification.json',JSON.stringify(report,null,2)+'\n');}
