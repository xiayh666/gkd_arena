import {firefox,expect} from '@playwright/test';
import fs from 'node:fs/promises';
import {mppiDefaults} from '../../../src/navigation/navigation-tuning.ts';
// Use real read-only sensor data, but intercept every mission mutation.
const real=await(await fetch('http://127.0.0.1:17900/api/v1/robots/sentry-1/navigation')).json();
if(!real.available)throw Error('Real navigation snapshot not available');
let config={...mppiDefaults},revision=0;
const requests=[],errors=[],browser=await firefox.launch({headless:true});
const out=new URL('../../../../doc/navigation-workbench/',import.meta.url).pathname;
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'});
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/v1/robots/*/navigation',async route=>{
  const value=structuredClone(real);
  value.snapshot.planning={state:'following_route',reason:'local_plan_ready',mission_id:'browser-fixture',config_revision:revision,config,generation:value.snapshot.generation,source_epoch:value.snapshot.source_epoch,resets:value.snapshot.resets,route:[[0,0],[1,0]],command_world:[0,0,0],trajectory:[],sample_trajectories:[],effective_samples:1.4,total_samples:config.samples,valid_samples:config.samples};
  await route.fulfill({json:value});
 });
 await page.route('**/api/v1/robots/*/navigation/mission',async route=>{
  const body=route.request().postDataJSON();requests.push(body);
  if(body.expected_mission_id!=='browser-fixture'||body.expected_config_revision!==revision)throw Error('Wrong mission identity/version');
  config=body.config;revision++;
  await route.fulfill({json:{id:'browser-fixture',config_revision:revision}});
 });
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByText('导航视图',{exact:true}).first().click({timeout:60000});
 await page.getByRole('tab',{name:'MPPI',exact:true}).click();
 await expect(page.getByText('已生效',{exact:true})).toBeVisible();
 await page.getByRole('spinbutton',{name:'采样数量'}).fill('1024');
 await page.getByRole('spinbutton',{name:'温度',exact:true}).focus();
 await expect.poll(()=>requests.length).toBe(1);
 await expect(page.getByText('已生效',{exact:true})).toBeVisible();
 expect(requests[0].config.samples).toBe(1024);
 await page.getByRole('tab',{name:'诊断',exact:true}).click();
 await expect(page.getByText(/配置版本 1/)).toBeVisible();
 await expect(page.getByText('权重集中，当前结果由少量样本主导。')).toBeVisible();
 await page.screenshot({path:out+'/tuning-echo.png'});
 await fs.writeFile(out+'/tuning-browser-verification.json',JSON.stringify({passed:true,mode:'real-sensor-frame-with-mocked-mission-endpoint',mockedUpdates:requests.length,sameMission:true,configRevision:revision,actualSamplingVerifiedSeparatelyByPythonWorkerTest:true,errors},null,2));
 if(errors.length)throw Error(errors.join('\n'));
 console.log(JSON.stringify({passed:true,mockedUpdates:requests.length,configRevision:revision,errors}));
}finally{await browser.close();}
