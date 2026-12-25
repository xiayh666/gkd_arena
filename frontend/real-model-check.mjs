import {chromium,expect} from '@playwright/test';
import fs from 'node:fs/promises';
const browser=await chromium.launch({channel:'chromium',headless:true,args:['--enable-unsafe-swiftshader']});
try{
 const page=await browser.newPage({viewport:{width:1500,height:1000}});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:15173/robots/infantry%3A1.0.2');
 await page.locator('canvas[data-ready="true"]').waitFor({timeout:60000});
 console.log('actual model ready',errors);
 await page.screenshot({path:'/tmp/arena-real-infantry.png'});
 async function checkLayout(){
  const failures=await page.evaluate(()=>{
   const canvas=document.querySelector('canvas[data-ready]');const origin=canvas.getBoundingClientRect();
   const body=JSON.parse(canvas.dataset.silhouette||'null'),errors=[];
   const elements=[...document.querySelectorAll('[aria-label^="定位 "]')].filter(e=>getComputedStyle(e).visibility==='visible');
   const rects=elements.map(e=>{const r=e.getBoundingClientRect();return {left:r.left-origin.left,right:r.right-origin.left,top:r.top-origin.top,bottom:r.bottom-origin.top};});
   const overlap=(a,b)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
   for(let i=0;i<rects.length;i++){if(body&&overlap(rects[i],body))errors.push('label obscures model');for(let j=i+1;j<rects.length;j++)if(overlap(rects[i],rects[j]))errors.push('labels overlap');}
   if(!elements.length)errors.push('no labels placed');return errors;
  });
  if(failures.length)throw Error(failures.join(', '));
 }
 await checkLayout();
 const region=await page.getByLabel('机器人模型画布').boundingBox();
 await page.mouse.move(region.x+region.width/2,region.y+region.height*.4);await page.mouse.down();
 await page.mouse.move(region.x+region.width/2+160,region.y+region.height*.4+20,{steps:8});await page.mouse.up();
 await checkLayout();await page.screenshot({path:'/tmp/arena-real-infantry-rotated.png'});
 await page.setViewportSize({width:1300,height:900});await page.waitForTimeout(400);await checkLayout();
 console.log('Visible-surface external labels passed model exclusion and mutual separation across camera/resize.');
 const canvas=page.getByLabel('机器人模型画布');
 const data=await canvas.evaluate(e=>e.toDataURL('image/webp',.92));
 await fs.writeFile('public/assets/robots/infantry.webp',Buffer.from(data.split(',')[1],'base64'));
 await page.getByRole('button',{name:'返回机器人'}).click();
 await expect(page.getByRole('img',{name:'infantry 机器人预览'})).toBeVisible();
 await page.screenshot({path:'/tmp/arena-real-infantry-cards.png'});
 console.log('Poster generated and card shown.');
 if(errors.length)throw Error(errors.join('\n'));
}finally{await browser.close();}
