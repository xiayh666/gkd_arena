// Existing isolated scene only. Explicit navigation task and manual unlock.
import {firefox,expect} from '@playwright/test';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const out=process.env.ARENA_ROUTE_OUTPUT;if(!out)throw Error('Set ARENA_ROUTE_OUTPUT');
await fs.mkdir(out,{recursive:true});
const browser=await firefox.launch({headless:true});
const report={passed:false,states:[],errors:[],nonzeroRcVelocityFrames:0};
let page;
try{
 page=await browser.newPage({viewport:{width:1920,height:1080},reducedMotion:'reduce'});
 page.on('pageerror',e=>report.errors.push(e.message));
 page.on('request',r=>{if(r.url().endsWith('/remotes/operator')){const v=r.postDataJSON()?.values;if(v&&(v.slice(0,4).some(x=>x!==0)||![0,-660].includes(v[4])))report.nonzeroRcVelocityFrames++;}});
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByRole('tab',{name:'导航视图',exact:true}).click();
 const start=page.getByRole('button',{name:'开始导航',exact:true});await expect(page.getByRole('button',{name:'绘制路线',exact:true})).toBeEnabled({timeout:30000});
 const position=await page.evaluate(async()=>{const v=await(await fetch('/api/v1/robots/sentry-1/navigation')).json();return v.snapshot.position_m;});
 await page.evaluate(p=>localStorage.setItem('arena.navigation.route.navigation-denoise:sentry-1',JSON.stringify([p.slice(0,2),[p[0]+.5,p[1]]])),position);
 await page.reload();await page.getByRole('tab',{name:'导航视图',exact:true}).click();
 await page.getByLabel('速度上限',{exact:true}).fill('0.05');
 async function waitSource(source){
  await expect.poll(async()=>{const v=await page.evaluate(async()=>{const v=await(await fetch('/api/v1/robots/sentry-1/navigation')).json();return v.snapshot?.planning?.control_link;});if(v)report.states.push(v);return v?.control_source;},{timeout:15000}).toBe(source);
 }
 await start.click();await waitSource('navigation');
 await page.getByRole('button',{name:'项目菜单',exact:true}).click();
 await page.getByRole('menuitem',{name:'遥控器',exact:true}).click();
 const remote=page.getByLabel('sentry-1 仿真操控');
 await remote.getByRole('button',{name:'发送解锁手势',exact:true}).click();
 await waitSource('remote');await expect(page.getByText('遥控已接管',{exact:true})).toBeVisible();
 await remote.getByRole('button',{name:'释放操控',exact:true}).click();
 await waitSource('navigation');
 await page.getByRole('button',{name:'停止导航',exact:true}).click();
 await waitSource('none');
 await expect(page.getByText('当前无控制源',{exact:true})).toBeVisible();
 await page.screenshot({path:out+'/control-authority.png'});
 assert.equal(report.nonzeroRcVelocityFrames,0);assert.deepEqual(report.errors,[]);report.passed=true;
}finally{
 if(page){
  const stop=page.getByRole('button',{name:'停止导航',exact:true});if(await stop.isEnabled().catch(()=>false))await stop.click().catch(()=>{});
 }
 await browser.close();await fs.writeFile(out+'/control-authority.json',JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,sources:[...new Set(report.states.map(s=>s.control_source))],nonzeroRcVelocityFrames:report.nonzeroRcVelocityFrames,errors:report.errors}));
}
