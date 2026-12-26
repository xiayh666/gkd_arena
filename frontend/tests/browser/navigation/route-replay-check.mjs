// Read-only display of an explicit offline sensor replay, never a live execution check.
import {firefox,expect} from '@playwright/test';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const input=process.env.ARENA_REPLAY_INPUT,out=process.env.ARENA_ROUTE_OUTPUT;
if(!input||!out)throw Error('Set ARENA_REPLAY_INPUT and ARENA_ROUTE_OUTPUT');
const snapshot=JSON.parse(await fs.readFile(input,'utf8'));
await fs.mkdir(out,{recursive:true});
const browser=await firefox.launch({headless:true});const errors=[];
try{
 const page=await browser.newPage({viewport:{width:1920,height:1080},reducedMotion:'reduce'});
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/v1/**',async route=>{
  assert.equal(route.request().method(),'GET','Replay cannot mutate live scene');
  if(route.request().url().endsWith('/robots/sentry-1/navigation'))await route.fulfill({json:{available:true,reason:'offline_sensor_replay',runtime_generation:'offline-sensor-replay',snapshot}});
  else await route.continue();
 });
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByRole('tab',{name:'导航视图',exact:true}).click();
 await expect(page.getByText(new RegExp('安全样本 '+snapshot.planning.valid_samples))).toBeVisible();
 await page.evaluate(()=>{const label=document.createElement('div');label.textContent='离线回放 · 历史真实传感器帧 · 不发送控制';Object.assign(label.style,{position:'fixed',left:'50%',top:'8px',transform:'translateX(-50%)',zIndex:'10000',background:'#fff3cd',color:'#4a3b10',padding:'8px 18px',border:'1px solid #c3ad5f',borderRadius:'4px',font:'bold 14px sans-serif'});document.body.append(label);});
 await page.screenshot({path:out+'/real-frame-replay.png'});assert.deepEqual(errors,[]);
 console.log(JSON.stringify({passed:true,scope:'offline replay; only GET allowed',errors}));
}finally{await browser.close();}
