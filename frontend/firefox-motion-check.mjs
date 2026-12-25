import {firefox} from '@playwright/test';
const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 await page.goto('http://127.0.0.1:15173/robots');
 await page.getByRole('button',{name:/infantry/}).waitFor();
 console.log('native',await page.evaluate(()=>typeof document.startViewTransition));
 // Robot motion uses the same path with or without native View Transition support.
 await page.evaluate(()=>{document.querySelector('.MuiDrawer-paper').dataset.identity='retained';});
 await page.getByRole('button',{name:/infantry/}).click();
 await page.waitForSelector('[data-robot-motion]');
 const first=await page.evaluate(()=>({overlay:document.querySelector('[data-robot-motion]').getBoundingClientRect().toJSON(),nav:document.querySelector('.MuiDrawer-paper').getBoundingClientRect().width,identity:document.querySelector('.MuiDrawer-paper').dataset.identity}));
 await page.waitForTimeout(150);
 const middle=await page.evaluate(()=>({overlay:document.querySelector('[data-robot-motion]')?.getBoundingClientRect().toJSON(),nav:document.querySelector('.MuiDrawer-paper').getBoundingClientRect().width}));
 await page.waitForSelector('[data-robot-motion]',{state:'detached'});
 const end=await page.evaluate(()=>({nav:document.querySelector('.MuiDrawer-paper').getBoundingClientRect().width,surface:document.querySelector('[data-robot-surface]').getBoundingClientRect().toJSON()}));
 console.log(JSON.stringify({first,middle,end}));
 if(first.identity!=='retained'||!middle.overlay||middle.overlay.width<=first.overlay.width||end.nav!==80)throw Error('Missing shared motion or persistent navigation');
 await page.getByRole('button',{name:/返回/}).first().click();
 await page.waitForSelector('[data-robot-motion]');
 await page.waitForSelector('[data-robot-motion]',{state:'detached'});
 console.log('return width',await page.locator('.MuiDrawer-paper').evaluate(e=>e.getBoundingClientRect().width));
}finally{await browser.close();}
