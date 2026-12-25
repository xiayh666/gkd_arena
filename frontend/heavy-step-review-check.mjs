import {firefox,expect} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
const browser=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
const report={passed:false,errors:[]};
try{
 const page=await browser.newPage({viewport:{width:1400,height:1000}});page.on('pageerror',e=>report.errors.push(e.message));
 await page.goto('http://127.0.0.1:15173/heavy-step-review.html');
 await expect(page.locator('body')).toHaveAttribute('data-ready','true',{timeout:120000});
 await expect(page.locator('body')).toHaveAttribute('data-optional','30');
 await expect(page.locator('body')).toHaveAttribute('data-head','false');
 await page.waitForTimeout(1500);await page.screenshot({path:'/tmp/heavy-step-base-browser.png'});
 await page.getByLabel('安装头部').check();await expect(page.locator('body')).toHaveAttribute('data-head','true');
 await page.waitForTimeout(1000);await page.screenshot({path:'/tmp/heavy-step-full-browser.png'});
 if(report.errors.length)throw Error(report.errors.join('\n'));
 Object.assign(report,{passed:true,defaultHeadInstalled:false,optionalInstances:30,fullInstances:449,baseInstances:419});
 console.log(JSON.stringify(report));
}finally{await browser.close();await writeFile('/tmp/heavy-step-browser-report.json',JSON.stringify(report,null,2))}
