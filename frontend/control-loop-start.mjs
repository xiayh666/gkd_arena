// Edit and launch only the fixture-owned single-robot project through the real editor.
import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
const backend=process.env.ARENA_CONTROL_URL;
assert(backend?.startsWith('http://127.0.0.1:'));
const browser=await firefox.launch({headless:true});
try {
 const page=await browser.newPage({viewport:{width:1600,height:1000}});
 page.setDefaultTimeout(30000);
 page.on('pageerror',e=>console.log('PAGE ERROR',e.message));
 await page.route('**/api/v1/**',async route=>{
  const response=await route.fetch({url:backend+new URL(route.request().url()).pathname});
  await route.fulfill({response});
 });
 if(process.env.ARENA_CONTROL_EXECUTABLE){
  console.log('Open robot');
  await page.goto('http://127.0.0.1:15173/robots/infantry%3A1.0.3');
  console.log('Program tab');
  await page.getByRole('tab',{name:'程序',exact:true}).click();
  console.log('Select RoboCtrl');
  await page.getByRole('treeitem',{name:'程序 roboctrl',exact:true}).click();
  console.log('Configure host launch');
  await page.getByLabel('启动方式',{exact:true}).click();
  await page.getByRole('option',{name:'本机文件',exact:true}).click();
  await page.getByLabel('程序文件',{exact:true}).fill(process.env.ARENA_CONTROL_EXECUTABLE);
  await page.getByLabel('配置文件',{exact:true}).fill(process.env.ARENA_CONTROL_CONFIGURATION);
  await page.getByLabel('附加参数',{exact:true}).fill('--log\ninfo');
  await expect.poll(async()=>{
   const d=await(await fetch(backend+'/api/v1/definitions/infantry%3A1.0.3/programs')).json();
   return d.programs.find(p=>p.id==='roboctrl').native_launch;
  }).toEqual({executable:process.env.ARENA_CONTROL_EXECUTABLE,configuration:process.env.ARENA_CONTROL_CONFIGURATION,arguments:['--log','info']});
  await page.reload();
  console.log('Program tab');
  await page.getByRole('tab',{name:'程序',exact:true}).click();
  console.log('Select RoboCtrl');
  await page.getByRole('treeitem',{name:'程序 roboctrl',exact:true}).click();
  await expect(page.getByLabel('配置文件',{exact:true})).toHaveValue(process.env.ARENA_CONTROL_CONFIGURATION);
 }
 console.log('Open project');
 await page.goto('http://127.0.0.1:15173/projects/native');
 await page.getByRole('button',{name:'a',exact:true}).click();
 await page.getByLabel('X 位置（米）',{exact:true}).fill(process.env.ARENA_CONTROL_X||'-2');
 await page.getByLabel('朝向（弧度）',{exact:true}).fill('0.2');
 await page.getByRole('button',{name:'启动 Webots',exact:true}).click();
 await expect.poll(async()=>{
  const s=await (await fetch(backend+'/api/v1/status')).json();
  if(s.scene.phase==='failed')throw Error(JSON.stringify(s.scene));
  return s.scene.phase;
 },{timeout:120000}).toBe('running');
 await page.screenshot({path:process.env.ARENA_CONTROL_SCREENSHOT});
 console.log('Editor pose edited and scene started');
} finally {await browser.close();}
