// Read-only real Firefox check: UI must identify the actual deployed controller.
import {firefox,expect} from '@playwright/test';
import fs from 'node:fs/promises';
const output=process.env.ARENA_SAC_OUTPUT||'../doc/navigation-sac';
await fs.mkdir(output,{recursive:true});
const browser=await firefox.launch({headless:true});
const report={passed:false,errors:[],mutations:[]};
try{
 const page=await browser.newPage({viewport:{width:1920,height:1080},reducedMotion:'reduce'});
 page.on('pageerror',e=>report.errors.push(e.message));
 await page.route('**/api/v1/**',async route=>{
  if(route.request().method()!=='GET'){report.mutations.push(route.request().url());await route.abort();}
  else await route.continue();
 });
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByRole('tab',{name:'导航视图',exact:true}).click();
 await expect(page.getByText('SAC 预训练策略',{exact:true})).toBeVisible({timeout:30000});
 await page.screenshot({path:output+'/sac-live.png'});
 await page.getByRole('tab',{name:'SAC',exact:true}).click();
 await expect(page.getByRole('spinbutton',{name:'速度上限',exact:true})).toBeVisible();
 await expect(page.getByRole('spinbutton',{name:'采样数量',exact:true})).toHaveCount(0);
 await page.screenshot({path:output+'/sac-constraints.png'});
 await page.getByRole('tab',{name:'诊断',exact:true}).click();
 await expect(page.getByText('SAC 每帧输出速度；图中绿色线条为当前指令的短时预测。')).toBeVisible();
 await expect(page.getByText('有效样本量',{exact:true})).toHaveCount(0);
 await page.screenshot({path:output+'/sac-diagnostics.png'});
 report.snapshot=await page.evaluate(async()=>{
  const view=await(await fetch('/api/v1/robots/sentry-1/navigation')).json();
  return {available:view.available,state:view.snapshot?.state,sampling:view.snapshot?.planning?.sampling};
 });
 if(report.errors.length||report.mutations.length)throw Error(JSON.stringify(report));
 report.passed=true;
}finally{
 await browser.close();
 await fs.writeFile(output+'/browser-verification.json',JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));
}
