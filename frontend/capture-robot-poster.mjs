// Render through the actual detail component; public poster only, no API writes.
import {chromium,expect} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
const browser=await chromium.launch({channel:'chromium',headless:true,args:['--enable-unsafe-swiftshader']});
try{
 const page=await browser.newPage({viewport:{width:1440,height:960}});
 await page.addInitScript(()=>localStorage.setItem('definitions/infantry%3A1.0.3/variants.selected','default'));
 await page.goto('http://127.0.0.1:15173/robots/infantry%3A1.0.3');
 const canvas=page.locator('canvas[data-ready="true"]');await expect(canvas).toBeVisible({timeout:120000});
 const capture=await canvas.evaluate(source=>{
  const silhouette=JSON.parse(source.dataset.silhouette||'null');if(!silhouette)throw Error('missing model silhouette');
  const bounds=source.getBoundingClientRect(),scale=source.width/bounds.width;
  const width=silhouette.right-silhouette.left,height=silhouette.bottom-silhouette.top;
  const size=Math.max(width,height)*1.3,cx=(silhouette.left+silhouette.right)/2,cy=(silhouette.top+silhouette.bottom)/2+size*.07;
  const output=document.createElement('canvas');output.width=800;output.height=800;const ctx=output.getContext('2d');ctx.fillStyle='#fffbff';ctx.fillRect(0,0,800,800);
  ctx.drawImage(source,(cx-size/2)*scale,(cy-size/2)*scale,size*scale,size*scale,0,0,800,800);
  return {data:output.toDataURL('image/webp',.94),model:source.dataset.modelSource,revision:source.dataset.modelRevision,silhouette};
 });
 await writeFile('public/assets/robots/infantry.webp',Buffer.from(capture.data.split(',')[1],'base64'));
 delete capture.data;await writeFile('/tmp/arena-poster-capture.json',JSON.stringify(capture,null,2));
 await page.getByRole('button',{name:'返回机器人',exact:true}).click();await page.screenshot({path:'/tmp/arena-matched-robot-card.png'});console.log(JSON.stringify(capture));
}finally{await browser.close();}
