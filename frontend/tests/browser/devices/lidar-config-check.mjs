// Real disposable backend: MID360 mounting autosave and typed creation through the desktop dialog.
import {firefox,expect} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const [origin,root]=process.argv.slice(2);
assert(origin?.startsWith('http://127.0.0.1:')&&root?.startsWith('/tmp/arena-lidar-'));
const browser=await firefox.launch({headless:true});
const errors=[];
try {
 const page=await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'});
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(origin+'/robots/camera-rig%3Aunversioned');
 await page.getByRole('button',{name:'PROTO',exact:true}).click();
 await page.getByRole('button',{name:'MID360',exact:true}).click();
 await page.keyboard.press('Escape');
 await page.getByRole('treeitem',{name:'激光雷达 MID360',exact:true}).click();
 await expect(page.getByRole('switch',{name:'启用仿真采集'})).toBeChecked();
 const input=page.getByRole('spinbutton',{name:'Z（m）'});await input.fill('0.45');
 const variants=async()=>{const r=await fetch(origin+'/api/v1/definitions/camera-rig%3Aunversioned/variants');return await r.json();};
 await expect.poll(async()=>(await variants()).find(v=>v.id==='capture').spec.entries['component:lidar'].lidar.mount.translation_m[2]).toBe(.45);
 await page.reload();await page.getByRole('treeitem',{name:'激光雷达 MID360',exact:true}).click();
 await expect(page.getByRole('spinbutton',{name:'Z（m）'})).toHaveValue('0.45');
 await page.getByLabel('机器人模块',{exact:true}).click({button:'right',position:{x:20,y:180}});
 await page.getByRole('menuitem',{name:'新建组件',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'新建组件'});await expect(dialog).toBeVisible();
 await dialog.getByRole('tab',{name:'激光雷达',exact:true}).click();
 await dialog.getByLabel('组件名称',{exact:true}).fill('备用雷达');
 await page.screenshot({path:root+'/lidar-create.png'});
 await dialog.getByRole('button',{name:'创建',exact:true}).click();
 await expect.poll(async()=>Object.values((await variants()).find(v=>v.id==='capture').spec.entries).some(e=>e.name==='备用雷达'&&e.component_type==='lidar'&&e.lidar?.enabled===false)).toBe(true);
 await page.reload();await page.getByRole('treeitem',{name:'激光雷达 备用雷达',exact:true}).click();
 await expect(page.getByRole('switch',{name:'启用仿真采集'})).not.toBeChecked();
 await page.screenshot({path:root+'/lidar-config.png'});
 assert.deepEqual(errors,[]);
 await writeFile(root+'/browser.json',JSON.stringify({passed:true,actualFixtureWrites:true,mountAutosaveAndReload:true,typedCreation:true,errors},null,2));
}finally {await browser.close();}
