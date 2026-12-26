// Reads the existing robot model. Selection and camera changes are local to the browser.
import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';

const origin=process.env.ARENA_URL||'http://127.0.0.1:17900';
const browser=await chromium.launch({channel:'chromium',headless:true,args:['--enable-unsafe-swiftshader']});
try {
 const page=await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'});
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.on('console',message=>{if(message.type()==='error'&&message.text().includes('THREE.WebGLProgram'))errors.push(message.text());});
 await page.route('**/api/**',route=>route.request().method()==='GET'?route.continue():route.abort());
 await page.goto(origin+'/robots/infantry%3A1.0.3');
 const canvas=page.getByLabel('机器人模型画布');
 await expect(canvas).toHaveAttribute('data-ready','true',{timeout:120000});
 await canvas.evaluate(el=>{
  const copy=document.createElement('canvas');
  copy.width=el.width;copy.height=el.height;
  const ctx=copy.getContext('2d',{willReadFrequently:true});
  const read=()=>{ctx.drawImage(el,0,0);return ctx.getImageData(0,0,copy.width,copy.height).data;};
  const before=read();
  window.compareOutline=()=>{
   const after=read();
   let changed=0,stroke=0,glow=0,fineLines=0,tintedSurface=0;
   for(let i=0;i<before.length;i+=4){
    if(Math.max(Math.abs(before[i]-after[i]),Math.abs(before[i+1]-after[i+1]),Math.abs(before[i+2]-after[i+2]))<=3)continue;
    changed++;
    const [r,g,b]=after.subarray(i,i+3);
    if(b>224&&r>=140&&g>=115&&b-r>20&&r-g>14)stroke++;
    if(before[i]>235&&before[i+1]>230&&b>240&&r>205&&b-r>7&&r-g>6)glow++;
    if(r>=100&&r<=158&&g>=60&&g<105&&b>=155&&b<=224&&b-r>50)fineLines++;
    if(b<140&&b-before[i+2]>6&&b-before[i+2]>r-before[i]+5&&before[i]<100)tintedSurface++;
   }
   return {changed,stroke,glow,fineLines,tintedSurface};
  };
  window.robotCanvas=el;
 });
 // The right front wheel is partly visible from the default camera; the mask must add
 // both a bright core and a weaker halo while leaving other pixels untouched.
 await page.getByRole('treeitem',{name:'电机 right_front_motor',exact:true}).click();
 await expect(canvas).not.toHaveAttribute('data-selected-parts','[]');
 const pixels=await page.evaluate(()=>window.compareOutline());
 assert(pixels.stroke>100,JSON.stringify(pixels));
 assert(pixels.glow>50,JSON.stringify(pixels));
 assert(pixels.fineLines>20,JSON.stringify(pixels));
 assert(pixels.tintedSurface>200,JSON.stringify(pixels));
 assert(pixels.changed<10000,JSON.stringify(pixels));
 if(process.env.ARENA_OUTLINE_SCREENSHOT)await canvas.screenshot({path:process.env.ARENA_OUTLINE_SCREENSHOT});
 await page.getByRole('button',{name:'整体',exact:true}).click();
 await expect(canvas).toHaveAttribute('data-selected-parts','[]');
 assert.equal((await page.evaluate(()=>window.compareOutline())).changed,0);
 assert(await canvas.evaluate(el=>el===window.robotCanvas));
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({passed:true,...pixels,clearedExactly:true,sameCanvas:true}));
}finally{await browser.close();}
