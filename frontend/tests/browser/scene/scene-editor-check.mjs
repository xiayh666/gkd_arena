import {chromium, expect} from '@playwright/test';
import assert from 'node:assert/strict';
// Only run against a disposable fixture runtime, never live robot configurations.
const backend=process.env.ARENA_TEST_URL || 'http://127.0.0.1:17901';
const browser=await chromium.launch({channel:'chromium',headless:true});
const get=async path=>(await fetch(backend+'/api/v1/'+path)).json();
try {
 const workspace=await get('project');
 assert.equal(workspace.id,'editor-test','Only the disposable editor-test fixture is allowed');
 assert(workspace.templates.every(t=>t.definition_id==='fixture'));
 const page=await browser.newPage({viewport:{width:1920,height:1080}});
 await page.route('**/api/v1/**',async route=>{
  const response=await route.fetch({url:backend+new URL(route.request().url()).pathname});
  await route.fulfill({response});
 });
 await page.goto('http://127.0.0.1:15173/projects');
 await page.getByRole('button',{name:/^editor-test/}).click();
 const start=page.getByRole('button',{name:'启动场景',exact:true});
 await expect(start).toBeEnabled();
 const scenes=page.getByRole('button',{name:'场景',exact:true});
 const picker=page.getByRole('dialog',{name:'场景管理'});
 const item=name=>page.getByRole('menuitem',{name,exact:true});
 const manage=async()=>{
  const id=(await scenes.innerText()).trim();
  await scenes.click();
  await expect(picker.getByRole('button',{name:'刷新项目',exact:true})).toBeVisible();
  await picker.getByRole('button',{name:'管理场景 '+id,exact:true}).click();
 };
 const save=async()=>{
  const button=page.getByRole('button',{name:'保存场景',exact:true});
  await button.click();await expect(button).toHaveCount(0);
 };
 await page.getByRole('button',{name:'添加',exact:true}).click();
 await item('机器人').click();
 await page.getByRole('menu',{name:'机器人',exact:true}).getByRole('menuitem').first().click();
 await page.getByLabel('X 位置（米）').fill('1.5');
 await expect(start).toBeEnabled();
 await manage();
 await expect(item('加载场景')).toHaveCount(0);
 await item('校验场景').click();
 await expect(page.getByText('场景校验通过。',{exact:true})).toBeVisible();
 assert.equal((await get('status')).scene.robots.length,1);
 await save();
 await manage();
 await expect(item('加载场景')).toBeEnabled();
 assert.equal((await get('status')).scene.robots.length,1);
 await item('加载场景').click();
 await expect.poll(async()=>(await get('status')).scene.robots.length).toBe(2);
 await expect(start).toBeEnabled();
 await start.click();
 await expect.poll(async()=>(await get('status')).scene.robots.every(r=>r.programs.some(p=>p.phase==='running'))).toBe(true);
 await page.getByRole('button',{name:'停止场景',exact:true}).click();
 await expect.poll(async()=>(await get('status')).scene.phase).toBe('stopped');
 await scenes.click();
 await picker.getByRole('button',{name:'新建场景',exact:true}).click();
 await page.getByLabel('场景标识').fill('second');
 await page.getByRole('button',{name:'创建',exact:true}).click();
 await expect(page.getByRole('button',{name:'场景状态：未保存',exact:true})).toBeVisible();
 await save();
 await expect.poll(async()=>(await get('project')).scenes.length).toBe(2);
 await manage();await item('加载场景').click();
 await expect.poll(async()=>(await get('status')).scene.id).toBe('second');
 assert.equal((await get('status')).scene.robots.length,0);
 await page.screenshot({path:'/tmp/arena-scene-editor.png'});
 console.log('Passed: edit, validate, save, explicit load, isolated start/stop, create and switch scene.');
}finally{await browser.close();}
