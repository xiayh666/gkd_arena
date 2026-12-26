// Real UI keyboard checks; remote requests intercepted so no robot receives test input.
import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const browser=await firefox.launch({headless:true});const calls=[];
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000}});
 page.on('console',m=>console.log('browser',m.text()));
 await page.route('**/api/v1/status',async route=>{const response=await route.fetch();const data=await response.json();data.scene.phase='running';for(const r of data.scene.robots){r.phase='running';r.devices_ready=true;r.environment_running=true;}await route.fulfill({json:data});});
 await page.route('**/api/v1/robots/*/remotes/*',route=>{const b=route.request().postDataJSON();if(b.action!=='send')console.log('remote action',b.action);calls.push({action:b.action,values:b.values});return route.fulfill({json:b.action==='claim'?{lease:'keyboard-fixture'}:{}});});
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByRole('button',{name:'项目菜单',exact:true}).click();
 await page.getByRole('menuitem',{name:'遥控器',exact:true}).click();
 await expect(page.getByRole('button',{name:'接管输入',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'发送解锁手势',exact:true}).click();
 await expect(page.getByText('再次解锁',{exact:true})).toBeVisible();
 assert.equal(calls.filter(c=>c.action==='claim').length,1);
 await page.keyboard.down('w');await expect.poll(()=>calls.at(-1)?.values?.[2]).toBe(660);
 await page.keyboard.up('w');await page.getByRole('button',{name:'50%',exact:true}).click();await page.keyboard.down('w');await expect.poll(()=>calls.at(-1)?.values?.[2]).toBe(330).catch(async e=>{console.log('UI',await page.locator('body').innerText());throw e;});
 await page.keyboard.down('Shift');await expect.poll(()=>calls.at(-1)?.values?.[2]).toBe(660);
 await page.keyboard.down('Control');await expect.poll(()=>calls.at(-1)?.values?.[2]).toBe(132);
 await page.keyboard.down('Space');await expect.poll(()=>calls.at(-1)?.values?.slice(0,4)).toEqual([0,0,0,0]);
 await page.keyboard.up('w');await page.keyboard.up('Control');await page.keyboard.up('Shift');await page.keyboard.up('Space');
 await page.getByLabel('infantry-1 仿真操控',{exact:true}).screenshot({path:'/tmp/arena-remote-redesign.png'});
 const previous=calls.length;
 await page.getByLabel('infantry-1 仿真操控',{exact:true}).focus();
 await page.keyboard.press('Enter');await expect.poll(()=>calls.slice(previous).some(c=>c.values?.[4]===-660)).toBe(true);
 await page.keyboard.press('Escape');await expect(page.getByText('待解锁',{exact:true})).toBeVisible();assert.equal(calls.at(-1)?.action,'release');
 const result={passed:true,remoteWritesIntercepted:true,physicalKeys:true,boost:true,precision:true,spaceNeutral:true,enterUnlock:true,escapeRelease:true};console.log(JSON.stringify(result));await writeFile('/tmp/arena-keyboard-control-verification.json',JSON.stringify(result,null,2));
}finally{await browser.close();}
