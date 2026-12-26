import {firefox,expect} from '@playwright/test';
import fs from 'node:fs/promises';
const out=new URL('../../../../doc/navigation-workbench/',import.meta.url).pathname;
const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'}),errors=[],writes=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(r.url().includes('/navigation/mission')&&r.method()!=='GET')writes.push(r.method());});
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByText('导航视图',{exact:true}).first().click({timeout:60000});
 const root=page.locator('div[aria-label="导航视图"]').last();await expect(root).toBeVisible();
 await expect(page.getByText('跟踪中',{exact:true})).toBeVisible({timeout:15000});
 await page.getByRole('tab',{name:'MPPI',exact:true}).click();
 await expect(page.getByRole('spinbutton',{name:'采样数量'})).toBeVisible();
 await page.screenshot({path:out+'/workbench-wide.png'});
 const before=await root.boundingBox();
 await page.setViewportSize({width:980,height:800});await page.waitForTimeout(400);
 await page.screenshot({path:out+'/workbench-narrow.png'});
 const after=await root.boundingBox();
 await page.getByRole('tab',{name:'诊断',exact:true}).click();
 await expect(page.getByText('有效样本量',{exact:true})).toBeVisible();
 await page.screenshot({path:out+'/workbench-diagnostics.png'});
 await fs.writeFile(out+'/browser-verification.json',JSON.stringify({errors,writes,wide:before,narrow:after},null,2));
 if(errors.length)throw Error(errors.join('\n'));if(writes.length)throw Error('Passive browsing wrote mission');
 console.log(JSON.stringify({errors,writes,wide:before,narrow:after}));
}finally{await browser.close();}
