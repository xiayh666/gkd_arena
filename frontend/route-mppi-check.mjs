// Real live scene. Only explicit navigation mission mutations are allowed.
import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const origin=process.env.ARENA_ROUTE_ORIGIN||'http://127.0.0.1:15173',out=process.env.ARENA_ROUTE_OUTPUT;
if(!out)throw Error('Set ARENA_ROUTE_OUTPUT');
const execute=process.env.ARENA_NATIVE_ROUTE_EXECUTE==='1';
await fs.mkdir(out,{recursive:true});
const browser=await firefox.launch({headless:true});
const report={passed:false,execute,errors:[],remoteErrors:[],nonzeroRcVelocityFrames:0};
let page,ownedMission=null;
async function stopOwnedMission(){
 if(!page||!ownedMission)return;
 const current=await page.evaluate(async()=>{const v=await(await fetch('/api/v1/robots/sentry-1/navigation')).json();return v.snapshot?.planning?.mission_id;}).catch(()=>null);
 if(current!==ownedMission){report.cleanup='skipped_foreign_or_missing_mission';return;}
 const stop=page.getByRole('button',{name:'停止导航',exact:true});
 if(await stop.isEnabled().catch(()=>false))await stop.click();
 ownedMission=null;
}
try{
 page=await browser.newPage({viewport:{width:1920,height:1080},reducedMotion:'reduce'});
 page.setDefaultTimeout(15000);
 page.on('pageerror',error=>report.errors.push(error.message));page.on('response',async r=>{if(r.url().endsWith('/remotes/operator')&&r.status()>=400){try{report.remoteErrors.push((await r.json()).message);}catch{}}});
 page.on('request',r=>{if(r.url().endsWith('/remotes/operator')){const v=r.postDataJSON()?.values;if(v&&(v[2]!==0||v[3]!==0))report.nonzeroRcVelocityFrames++;}});
 await page.route('**/api/v1/**',async route=>{const request=route.request();if(request.method()!=='GET')assert(request.url().endsWith('/navigation/mission'),'unexpected mutation');await route.continue();});
 await page.goto(origin+'/projects/infantry');
 await page.getByRole('tab',{name:'导航视图',exact:true}).click();
 await expect(page.getByRole('button',{name:'绘制路线',exact:true})).toBeEnabled({timeout:60000});
 const initial=await page.evaluate(async()=>{const v=await(await fetch('/api/v1/robots/sentry-1/navigation')).json();return v.snapshot;});
 assert.equal(initial.state,'tracking');assert(initial.support_grid);
 assert(!initial.planning?.mission_id||initial.planning.state==='idle','another navigation task is active; do not replace it');
 report.initialPosition=initial.position_m;
 const target=process.env.ARENA_ROUTE_TEST_GOAL?JSON.parse(process.env.ARENA_ROUTE_TEST_GOAL):[initial.position_m[0]+Number(process.env.ARENA_ROUTE_TEST_DISTANCE||'.5'),initial.position_m[1]];
 const route=[initial.position_m.slice(0,2),target];
 report.route=route;report.maxSpeed=Number(process.env.ARENA_ROUTE_TEST_SPEED||'.8');
 // Seed only the local draft; the mission itself must be submitted through the real UI.
 await page.evaluate(route=>localStorage.setItem('arena.navigation.route.navigation-denoise:sentry-1',JSON.stringify(route)),route);
 await page.reload();await page.getByRole('tab',{name:'导航视图',exact:true}).click();
 await expect(page.getByText('2 个路线点 · 米制里程计坐标')).toBeVisible();
 if(process.env.ARENA_ROUTE_TEST_SPEED)await page.getByLabel('速度上限',{exact:true}).fill(process.env.ARENA_ROUTE_TEST_SPEED);
 const replyPromise=page.waitForResponse(r=>r.url().endsWith('/navigation/mission')&&r.request().method()==='POST');
 await page.getByRole('button',{name:'开始导航',exact:true}).click();
 const reply=await replyPromise;assert(reply.ok());ownedMission=(await reply.json()).id;report.mission_id=ownedMission;
 await expect(page.getByText('沿路线前进',{exact:true})).toBeVisible({timeout:20000});
 await page.getByRole('button',{name:'地面支撑',exact:true}).click();
 await expect(page.getByLabel('局部地面支撑与规划')).toBeVisible();
 await page.screenshot({path:out+'/local-planning.png'});
 if(execute){
  const seen=[],deadline=Date.now()+Number(process.env.ARENA_ROUTE_TEST_TIMEOUT_MS||'20000');
  while(Date.now()<deadline){
   const state=await page.evaluate(async()=>{const v=await(await fetch('/api/v1/robots/sentry-1/navigation')).json();const s=v.snapshot;return s?{mission_id:s.planning?.mission_id,position:s.position_m,state:s.planning?.state,reason:s.planning?.reason,remaining:s.planning?.remaining_distance,link:s.planning?.control_link,sequence:s.sequence,time_ns:s.time_ns,orientation:s.orientation_xyzw,command:s.planning?.command_world,prediction:s.planning?.trajectory,valid_samples:s.planning?.valid_samples,effective_samples:s.planning?.effective_samples,local_goal:s.planning?.local_goal,effective_goal:s.planning?.effective_goal}:null;});
   seen.push(state);report.motion=seen;
   if(state?.mission_id&&state.mission_id!==ownedMission){report.interrupted='mission_replaced';throw Error('Task replaced by another operator; execution check stopped');}
   if(state?.state===(process.env.ARENA_ROUTE_TEST_EXPECTED||'reached'))break;
   await page.waitForTimeout(200);
  }
  report.motion=seen;await page.screenshot({path:out+'/native-execution.png'});
  await stopOwnedMission();
  report.reached=seen.at(-1)?.state==='reached';
  report.displacement=seen.at(-1)?.position?Math.hypot(...seen.at(-1).position.slice(0,2).map((v,i)=>v-initial.position_m[i])):0;
  assert.equal(report.nonzeroRcVelocityFrames,0,'Navigation velocity must not travel over RC');
  assert(seen.some(s=>s?.link?.control_source==='navigation'),'native navigation never acquired control');
  assert.equal(seen.at(-1)?.state,process.env.ARENA_ROUTE_TEST_EXPECTED||'reached','native navigation did not reach expected terminal state');
 }
 const final=await page.evaluate(async()=>{const v=await(await fetch('/api/v1/robots/sentry-1/navigation')).json();const s=v.snapshot;return {snapshot:s?{position_m:s.position_m,sequence:s.sequence,planning:s.planning?{state:s.planning.state,reason:s.planning.reason,remaining_distance:s.planning.remaining_distance,compute_ms:s.planning.compute_ms}:null}:null};});
 report.planning={state:final.snapshot.planning.state,compute_ms:final.snapshot.planning.compute_ms,sequence:final.snapshot.sequence};
 assert.deepEqual(report.errors,[]);report.passed=true;
}finally{if(execute)await stopOwnedMission().catch(()=>{});await browser.close();await fs.writeFile(out+'/report.json',JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,execute:report.execute,reached:report.reached,displacement:report.displacement,planning:report.planning,errors:report.errors,remoteErrors:report.remoteErrors,alerts:report.alerts,disconnected:report.disconnected}));}
