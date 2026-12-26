// Render exact planner input/results as navigation canvas PNGs without sending controls.
import {firefox} from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
const [directory,out]=process.argv.slice(2);
if(!directory||!out)throw Error('Usage: node scripts/render-mppi-failures.mjs CAPTURE_DIR OUTPUT_DIR');
await fs.mkdir(out,{recursive:true});
const files=(await fs.readdir(directory)).filter(f=>f.endsWith('.json')).sort();
const browser=await firefox.launch({headless:true});
let snapshot=null;
try{
 const page=await browser.newPage({viewport:{width:1920,height:1080},reducedMotion:'reduce'});
 await page.route('**/api/v1/**',async route=>{
  if(route.request().method()!=='GET')throw Error('Replay attempted a write');
  if(/\/robots\/[^/]+\/navigation$/.test(new URL(route.request().url()).pathname))
   await route.fulfill({json:{available:true,reason:'offline_replay',runtime_generation:'mppi-failure-replay',snapshot}});
  else await route.continue();
 });
 await page.goto('http://127.0.0.1:15173/projects/infantry');
 await page.getByRole('tab',{name:'导航视图',exact:true}).click();
 await page.getByRole('button',{name:'去噪',exact:true}).click();
 for(const file of files){
  const record=JSON.parse(await fs.readFile(path.join(directory,file),'utf8'));
  snapshot={...record.frame,schema_version:1,pointcloud:[],trajectory:[],planning:record.result};
  const seq=snapshot.sequence;
  await page.waitForFunction(seq=>document.querySelector('canvas[aria-label="模型去噪栅格"]')?.dataset.sequence===String(seq),seq,{timeout:10000});
  const canvas=page.getByLabel('模型去噪栅格');
  await canvas.screenshot({path:path.join(out,file.replace(/\.json$/,'.png'))});
  await fs.copyFile(path.join(directory,file),path.join(out,file));
  console.log(file,record.result.three_speed_failures.map(x=>x.rejections));
 }
}finally{await browser.close();}
