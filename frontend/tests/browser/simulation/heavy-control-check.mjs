// Actual UI -> actual temporary runtime lease -> heavy native control. No mocked input.
import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
const api=process.env.ARENA_HEAVY_TEST_API,telemetry=process.env.ARENA_HEAVY_TELEMETRY;
assert(api&&telemetry,'Run through tools/robots/check_heavy_control.py --browser');
const get=async()=>JSON.parse(await readFile(telemetry,'utf8'));
const workspace=await(await fetch(api+'/api/v1/project')).json();
const browser=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
const report={passed:false,actualLease:true,errors:[]};
let page;
try{
 page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(30000);
 page.on('pageerror',e=>report.errors.push(e.message));
 page.on('requestfinished',request=>{if(request.url().includes('/remotes/'))report.maxResponseMs=Math.max(report.maxResponseMs||0,request.timing().responseEnd);});
 page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/remotes/')){const body=request.postDataJSON();if(body.action==='send'){report.frames=(report.frames||0)+1;if(body.values[12]>=12)report.target=body.values;if(body.values[4]===-660)report.unlockFrame=body.values;}}});
 await page.goto(api+'/projects/'+encodeURIComponent(workspace.id));
 await expect(page.getByLabel('三维场景画布',{exact:true})).toHaveAttribute('data-ready','true',{timeout:30000});
 await page.getByRole('button',{name:'项目菜单',exact:true}).click();
 await page.getByRole('menuitem',{name:'遥控器',exact:true}).click();
 await expect(page.getByRole('button',{name:'发送解锁手势'})).toBeEnabled();
 await page.waitForTimeout(800);
 assert.equal((await get()).state,'no_force');
 await page.getByRole('button',{name:'发送解锁手势',exact:true}).click();
 try{await expect.poll(async()=>(await get()).state,{timeout:5000}).toBe('enabled');}catch(e){report.state=await get();report.pageText=await page.locator('body').innerText();await page.screenshot({path:'/tmp/arena-heavy-ui-failure.png'});throw e;}
 // Delay delivery of one successful acknowledgement, never the input itself.
 const beforeDelay=report.frames;
 await page.evaluate(()=>{
  const original=window.fetch;
  window.fetch=async(input,init)=>{
   if(!String(input).includes('/remotes/')||JSON.parse(init.body).action!=='send')
    return original(input,init);
   window.fetch=original;
   const response=await original(input,init);
   await new Promise(resolve=>setTimeout(resolve,180));
   window.delayedControlReply=response.ok;
   return response;
  };
 });
 await expect.poll(()=>page.evaluate(()=>window.delayedControlReply)).toBe(true);
 await page.waitForTimeout(80);
 await expect(page.getByText('输入已接管',{exact:true})).toBeVisible();
 assert.equal((await get()).state,'enabled');
 report.framesDuringDelayedReply=report.frames-beforeDelay;
 assert(report.framesDuringDelayedReply>=5);
 if(await page.getByRole('button',{name:'左电磁铁',exact:true}).count()){
  const magnets=async()=>await(await fetch(api+'/api/v1/robots/heavy/electromagnets')).json();
  await page.getByRole('button',{name:'左电磁铁',exact:true}).click();
  await expect.poll(async()=>(await magnets()).arm_left_magnet?.powered,{timeout:3000}).toBe(true);
  await page.getByRole('button',{name:'右电磁铁',exact:true}).click();
  await expect.poll(async()=>(await magnets()).arm_right_magnet?.powered,{timeout:3000}).toBe(true);
  await page.getByRole('button',{name:'左电磁铁',exact:true}).click();
  await expect.poll(async()=>(await magnets()).arm_left_magnet?.powered,{timeout:3000}).toBe(false);
  report.actualElectromagnetControl=true;
 }
 const click=name=>page.getByRole('button',{name,exact:true}).click();
 await click('项目菜单');
 await page.getByRole('menuitem',{name:'末端示教',exact:true}).click();
 await expect(page.getByLabel('机械臂三维示教')).toHaveAttribute('data-ready','true',{timeout:30000});
 await click('关节微调');
 await page.screenshot({path:'/tmp/teachscreen.png'});
 for(const id of [3,7]){
  if(id===7)await click('右臂');
  const angle=async()=>(await get()).axes.find(a=>a.id===id).position_rad;
  const start=await angle();
  report["stateBefore"+id]=(await get()).state;
  if((await get()).state!=="enabled"){await click("发送解锁手势");await page.waitForTimeout(700);}
  assert.equal((await get()).state,"enabled");
  await page.getByLabel('肘微调',{exact:true}).fill('25');
  if(id===3){
   // Round trip a reachable pose through the Cartesian fields, discarding the joint plan first.
   const fields=['X','Y','Z','Rx','Ry','Rz'].map(a=>page.getByLabel('目标'+a,{exact:true}));
   const target=await Promise.all(fields.map(f=>f.inputValue()));
   await click('同步当前');
   await fields[2].fill('999');
   await expect(page.getByRole('button',{name:'执行目标',exact:true})).toBeDisabled();
   for(const [i,f] of fields.entries())await f.fill(target[i]);
   await expect(page.getByRole('button',{name:'执行目标',exact:true})).toBeEnabled();
   report.cartesianPreview=true;
  }
  await page.waitForTimeout(200);
  assert(Math.abs(await angle()-start)<.03);
  await click('执行目标');
  await page.waitForTimeout(550);report["during"+id]=(await get()).state;
  await expect.poll(angle,{timeout:9000}).toBeCloseTo(25*Math.PI/180,1);
  await expect(page.getByText('已到位',{exact:true})).toBeVisible({timeout:6000});
 }
 await page.getByRole('button',{name:'释放操控',exact:true}).click();
 await expect.poll(async()=>(await get()).state,{timeout:3000}).toBe('no_force');
 if(report.actualElectromagnetControl)await expect.poll(async()=>{const m=await(await fetch(api+'/api/v1/robots/heavy/electromagnets')).json();return Object.values(m).every(v=>!v.powered)},{timeout:3000}).toBe(true);
 assert.deepEqual(report.errors,[]);Object.assign(report,{passed:true,rightElbowMoved:true,releaseNoForce:true});
 console.log(JSON.stringify(report));
}catch(error){report.failure=String(error);if(page){report.pageText=await page.locator('body').innerText();await page.screenshot({path:'/tmp/heavy-magnet-browser-failure.png'});}throw error;}finally{await browser.close();await writeFile('/tmp/arena-heavy-operator-verification.json',JSON.stringify(report,null,2)+'\n');}
