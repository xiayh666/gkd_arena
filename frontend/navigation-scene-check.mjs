import {firefox,expect} from '@playwright/test';
const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await expect(page.getByText('navigation-debug',{exact:true}).first()).toBeVisible({timeout:30000});
 await expect(page.getByText('sentry-1',{exact:true}).first()).toBeVisible();
 await page.screenshot({path:'/tmp/arena-navigation-scene.png'});
 if(errors.length)throw Error(errors.join('\n'));
 console.log('Navigation scene and sentry visible in Firefox; no page errors');
}finally{await browser.close();}
