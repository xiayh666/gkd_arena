import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const base=process.env.ARENA_PROJECT_URL||'http://127.0.0.1:17900';
const get=async path=>{const r=await fetch(base+'/api/v1/'+path);assert(r.ok);return r.json();};
const initial=await get('project');
assert.equal((await get('status')).scene.physics_running,false);
if(initial.id!=='infantry'){const r=await fetch(base+'/api/v1/projects/infantry/load',{method:'POST'});assert(r.ok,await r.text());}
const before=await get('project/scenes/ordinary');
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
 if ((await get('project')).id !== 'heavy')
  await page.getByRole('button',{name:'切换仿真到 heavy',exact:true}).click();
 await expect.poll(async()=>(await get('project')).id).toBe('heavy');
 const heavy=await get('project');assert.equal(heavy.scenes.length,1);assert.equal(heavy.templates.find(t=>t.key==='heavy').version,'1.0.2');
 assert.equal((await get('status')).scene.id,'heavy-ordinary');
 const scene=await get('project/scenes/ordinary');assert.equal(scene.document.robots[0].id,'heavy-1');assert(scene.document.robots[0].programs.includes('heavyctrl'));
 await expect(page.getByRole('button',{name:'启动 Webots',exact:true})).toBeVisible();
 await expect(page.getByLabel('三维场景画布',{exact:true})).toHaveAttribute('data-ready','true');
 const canvas=page.getByLabel('三维场景画布',{exact:true});
 await expect(canvas).toHaveAttribute('data-model-source','/assets/robots/assembly27.glb');
 await expect(canvas).toHaveAttribute('data-loaded-models','1');
 await page.getByText('heavy-1',{exact:true}).first().click();
 await page.getByRole('button',{name:'聚焦',exact:true}).click();
 await page.screenshot({path:'/tmp/arena-heavy-project.png'});
 const response=await fetch(base+'/api/v1/projects/infantry/load',{method:'POST'});assert(response.ok,await response.text());
 assert.deepEqual(await get('project/scenes/ordinary'),before);
 const restore=await fetch(base+'/api/v1/projects/heavy/load',{method:'POST'});assert(restore.ok,await restore.text());
 await page.reload();await expect(page).toHaveURL(/\/projects\/heavy$/);await expect(page.getByRole('button',{name:'启动 Webots',exact:true})).toBeVisible();
 assert.deepEqual(report.errors,[]);Object.assign(report,{passed:true,separateProjects:true,infantryUnchanged:true,heavySceneReady:true,physicsStarted:false});
 console.log(JSON.stringify(report));
}finally{await browser.close();await writeFile('/tmp/arena-heavy-project-verification.json',JSON.stringify(report,null,2)+'\n');}
