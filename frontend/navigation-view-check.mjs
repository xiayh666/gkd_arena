import {firefox,expect}from '@playwright/test';
import fs from 'node:fs/promises';
const robot=process.env.ARENA_NAVIGATION_TEST_ROBOT||'sentry';
const api=process.env.ARENA_NAVIGATION_TEST_API,out=process.env.ARENA_NAVIGATION_TEST_OUTPUT||'/tmp/arena-navigation-view-browser';
if(!api)throw Error('Set ARENA_NAVIGATION_TEST_API to the isolated fixture API');
await fs.mkdir(out,{recursive:true});const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/v1/robots/*/navigation',async route=>{const response=await route.fetch({url:api+'/api/v1/robots/'+encodeURIComponent(robot)+'/navigation'});await route.fulfill({response});});
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByText('导航视图',{exact:true}).first().click({timeout:60000});
 if(process.env.ARENA_NAVIGATION_TEST_READY)await fs.writeFile(process.env.ARENA_NAVIGATION_TEST_READY,'ready');
 await expect(page.getByText('跟踪中',{exact:true})).toBeVisible({timeout:60000});
 const map=page.getByLabel('黑白栅格与LIO轨迹');await expect(map).toBeVisible();
 await expect.poll(async()=>map.evaluate(c=>{const p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let black=0,white=0;for(let i=0;i<p.length;i+=4){if(p[i]>=20&&p[i]<=35&&p[i]===p[i+1])black++;if(p[i]>250&&p[i+1]>250&&p[i+2]>250)white++;}return black>100&&white>10000;}),{timeout:10000}).toBe(true);
 await page.screenshot({path:out+'/map.png'});
 await page.getByRole('button',{name:'点云',exact:true}).click();await expect(page.getByLabel('LIO点云与轨迹').locator('canvas')).toBeVisible();
 await page.waitForTimeout(700);await page.screenshot({path:out+'/cloud.png'});
 const snapshot=await(await fetch(api+'/api/v1/robots/'+encodeURIComponent(robot)+'/navigation')).json();if(!snapshot.available||!snapshot.snapshot.pointcloud.length||!snapshot.snapshot.trajectory.length)throw Error('missing real navigation output');
 if(errors.length)throw Error(errors.join('\n'));
 const result={passed:true,source:robot==='sentry'?'real Webots/native RoboNav isolated fixture':'real running Arena scene and native RoboNav',pointcloud:snapshot.snapshot.pointcloud.length,trajectory:snapshot.snapshot.trajectory.length,sequence:snapshot.snapshot.sequence,map:out+'/map.png',cloud:out+'/cloud.png',page_errors:errors};await fs.writeFile(out+'/report.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await browser.close();}
