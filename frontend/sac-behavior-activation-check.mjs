import {firefox,expect} from '@playwright/test';
import fs from 'node:fs/promises';
const report={passed:false,errors:[],writes:[]};const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000}});
 page.on('pageerror',e=>report.errors.push(e.message));
 await page.route('**/api/v1/**',async route=>{if(route.request().method()==='GET')return route.continue();report.writes.push(route.request().url());return route.fulfill({status:409,contentType:'application/json',body:'{"message":"Read-only verification"}'});});
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByRole('tab',{name:'导航视图',exact:true}).click();
 await page.getByRole('tab',{name:'SAC',exact:true}).click();
 await expect(page.getByRole('spinbutton',{name:'速度上限',exact:true})).toHaveValue('3');
 await expect(page.getByRole('spinbutton',{name:'加速度上限',exact:true})).toHaveValue('2');
 await expect(page.getByRole('spinbutton',{name:'足迹半径',exact:true})).toHaveValue('0.312');
 await expect(page.getByRole('spinbutton',{name:'终点容差',exact:true})).toHaveValue('0.3');
 await page.screenshot({path:'../doc/navigation-sac-posttraining/behavior-activated-navigation.png'});
 report.passed=!report.errors.length&&!report.writes.length;
 console.log(JSON.stringify(report));
}finally{await browser.close();await fs.writeFile('../doc/navigation-sac-posttraining/behavior-activation-browser-verification.json',JSON.stringify(report,null,2));}
