import {firefox} from '@playwright/test';
const origin='http://127.0.0.1:15173',out='doc/course-report/assets';
const b=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
try{const page=await b.newPage({viewport:{width:1600,height:1000}});let errors=[];page.on('pageerror',e=>errors.push(String(e)));
await page.goto(origin+'/robots');await page.waitForTimeout(2500);await page.screenshot({path:out+'/robot-library.png'});
await page.getByRole('button',{name:/infantry/}).click();await page.waitForURL('**/robots/**');await page.waitForSelector('canvas[data-ready="true"]');await page.waitForTimeout(1500);await page.screenshot({path:out+'/robot-components.png'});
for(const [tab,file] of [['接口','robot-interfaces'],['程序','robot-programs']]){await page.getByRole('tab',{name:tab,exact:true}).click();await page.waitForTimeout(800);await page.screenshot({path:out+'/'+file+'.png'});}
await page.goto(origin+'/devices');await page.waitForTimeout(2200);await page.screenshot({path:out+'/device-library.png'});
await page.getByRole('button',{name:'DJI_M3508',exact:true}).click();await page.waitForURL('**/devices/DJI_M3508');await page.waitForTimeout(2000);await page.screenshot({path:out+'/device-parameters.png'});
await page.getByRole('tab',{name:'使用情况',exact:true}).click();await page.waitForTimeout(700);await page.screenshot({path:out+'/device-usage.png'});
await page.goto(origin+'/projects');await page.waitForTimeout(1000);console.log('projectButtons',await page.getByRole('button').allTextContents());console.log(JSON.stringify({errors}));
}finally{await b.close();}
