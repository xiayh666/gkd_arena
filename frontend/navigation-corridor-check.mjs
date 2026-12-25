// Real UI/read-only backend verification. Never changes a live navigation task.
import {firefox,expect} from '@playwright/test';
import fs from 'node:fs/promises';
const report={passed:false,errors:[],intercepted:[]};
const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'});
 page.on('pageerror',error=>report.errors.push(error.message));
 await page.route('**/api/v1/**',async route=>{
  if(route.request().method()==='GET'){await route.continue();return;}
  report.intercepted.push({url:route.request().url(),body:route.request().postDataJSON()});
  await route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({message:'Read-only verification intercepted mutation'})});
 });
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByRole('tab',{name:'导航视图',exact:true}).click();
 await expect(page.getByRole('tab',{name:'SAC',exact:true})).toBeVisible({timeout:30000});
 await page.getByRole('tab',{name:'SAC',exact:true}).click();
 const control=page.getByRole('switch',{name:'限制路线走廊',exact:true});
 report.initialChecked=await control.isChecked();
 if(!report.initialChecked){
  await control.check();
  await expect(page.getByRole('spinbutton',{name:'走廊宽度',exact:true})).toBeEnabled();
 }
 await control.uncheck();
 await expect(control).not.toBeChecked();
 await expect(page.getByRole('spinbutton',{name:'走廊宽度',exact:true})).toBeDisabled();
 await page.waitForTimeout(750);
 if(report.intercepted.length){
  if(!report.intercepted.every(r=>r.url.endsWith('/navigation/mission')&&r.body.config.corridor_enabled===false))throw Error('unexpected mutation');
 }
 await page.screenshot({path:'../doc/navigation-sac/corridor-switch.png'});
 report.passed=!report.errors.length;report.liveWritesSent=0;
 console.log(JSON.stringify(report));
}finally{
 await browser.close();await fs.writeFile('../doc/navigation-sac/corridor-browser-verification.json',JSON.stringify(report,null,2));
}
