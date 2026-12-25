// Disposable backend only: configure and persist real camera mount settings after physics stops.
import {firefox,expect} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const [origin,root]=process.argv.slice(2);
assert(origin?.startsWith('http://127.0.0.1:')&&root?.startsWith('/tmp/arena-camera-'));
const browser=await firefox.launch({headless:true});
const errors=[];
try {
 const page=await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'});
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(origin+'/robots/camera-rig%3Aunversioned');
 await page.getByRole('button',{name:'PROTO',exact:true}).click();
 await page.getByRole('button',{name:'仿真相机',exact:true}).click();
 await page.keyboard.press('Escape');
 await page.getByRole('treeitem',{name:'相机 前视相机'}).click();
 await expect(page.getByRole('switch',{name:'启用仿真采集'})).toBeChecked();
 await expect(page.getByRole('combobox',{name:'安装节点'})).toHaveText('MOUNT');
 const input=page.getByRole('spinbutton',{name:'X（m）'});const next=(await input.inputValue())==='0.35'?'0.36':'0.35';
 await input.fill(next);
 await expect.poll(async()=>{const r=await fetch(origin+'/api/v1/definitions/camera-rig%3Aunversioned/variants');const all=await r.json();return all.find(v=>v.id==='capture').spec.entries['component:eye'].camera.mount.translation_m[0];}).toBe(Number(next));
 await page.reload();
 await page.getByRole('treeitem',{name:'相机 前视相机'}).click();
 await expect(page.getByRole('spinbutton',{name:'X（m）'})).toHaveValue(next);
 await page.screenshot({path:root+'/camera-config.png'});
 assert.deepEqual(errors,[]);
 await writeFile(root+'/browser.json',JSON.stringify({passed:true,actualFixtureWrites:true,mount:'MOUNT',autosaveAndReload:true,errors},null,2));
}finally {await browser.close();}
