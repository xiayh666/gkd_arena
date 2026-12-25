import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const base='http://127.0.0.1:17900/api/v1/';
const api=async(path,body)=>{const r=await fetch(base+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json();assert(r.ok,JSON.stringify(j));return j};
for(let i=0;i<60;i++){try{await api('health');break}catch{await new Promise(r=>setTimeout(r,300))}}
await api('projects/heavy/load',{});
const operation=await api('scene/start',{});
for(let i=0;i<300;i++){const s=await api('operations/'+operation.id);if(s.state==='completed')break;assert.notEqual(s.state,'failed',s.message);await new Promise(r=>setTimeout(r,200))}
const browser=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
const report={passed:false,errors:[]};let page;
try{
 const status=await api('status');assert(status.scene.physics_running);assert(status.scene.robots[0].devices_ready);report.physicsReady=true;
 const catalog=await api('catalog');const robot=catalog.robots.find(r=>r.instance_id==='heavy-1');assert.equal(robot.motors.length,12);assert.equal(robot.electromagnets.length,2);
 page=await browser.newPage({viewport:{width:1500,height:1000}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.errors.push(e.message));
 await page.goto('http://127.0.0.1:15173/projects/heavy');await expect(page.getByLabel('三维场景画布',{exact:true})).toHaveAttribute('data-ready','true',{timeout:90000});
 await page.getByRole('tab',{name:'运行状态',exact:true}).click();await page.waitForTimeout(600);
 await page.getByRole('button',{name:'接管输入',exact:true}).click();await expect(page.getByText('输入已接管',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'发送解锁手势',exact:true}).click();await page.waitForTimeout(650);
 const magnets=async()=>await api('robots/heavy-1/electromagnets');
 await page.getByRole('button',{name:'左电磁铁',exact:true}).click();await expect.poll(async()=>(await magnets()).arm_left_magnet?.powered).toBe(true);
 await page.getByRole('button',{name:'右电磁铁',exact:true}).click();await expect.poll(async()=>(await magnets()).arm_right_magnet?.powered).toBe(true);
 await page.getByRole('button',{name:'释放操控',exact:true}).click();await expect.poll(async()=>Object.values(await magnets()).every(m=>!m.powered)).toBe(true);
 assert.deepEqual(report.errors,[]);Object.assign(report,{passed:true,formalUiPowerControl:true,releaseBothOff:true,version:robot.version});
 await page.screenshot({path:'/tmp/heavy-magnet-main.png'});console.log(JSON.stringify(report));
}catch(error){report.failure=String(error);if(page)report.pageText=await page.locator('body').innerText();throw error;}
finally{
 await browser.close();const stop=await api('scene/stop',{});
 for(let i=0;i<100;i++){const s=await api('operations/'+stop.id);if(s.state==='completed')break;await new Promise(r=>setTimeout(r,100))}
 await writeFile('/tmp/heavy-magnet-main-report.json',JSON.stringify(report,null,2)+'\n');
}
