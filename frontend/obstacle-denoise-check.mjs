import {firefox,expect} from '@playwright/test';
import fs from 'node:fs/promises';
const output='/tmp/arena-obstacle-denoise';await fs.mkdir(output,{recursive:true});
const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1600,height:1050}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:15173/experiments/obstacles');
 await expect(page.getByText('区域保留得分：',{exact:false})).toBeVisible({timeout:30000});
 const meta=await(await page.request.get('http://127.0.0.1:15173/experiments/obstacles-v2/view.json')).json();
 if(meta.task!=='region-denoise'||!meta.report.injected_noise_points)throw Error('Not denoising experiment');
 for(const title of ['干净参考','加入随机噪点','区域去噪结果'])await expect(page.getByText(title,{exact:true})).toBeVisible();
 const map=page.getByLabel('加入随机噪点交互地图'),rect=await map.boundingBox(),scale=Math.min((rect.width-28)/meta.width,(rect.height-28)/meta.height),ox=rect.width/2-meta.width*scale/2,oy=rect.height/2-meta.height*scale/2;
 const click=async cell=>map.click({position:{x:ox+(cell.x+.5)*scale,y:oy+(meta.height-cell.y-.5)*scale}});
 const noise=meta.cells.find(c=>!c.reference_obstacle&&meta.model[c.y*meta.width+c.x]===0);
 if(!noise)throw Error('No rejected false-region candidate');await click(noise);
 await expect(page.getByText('干净参考：原本无障碍',{exact:true})).toBeVisible();await expect(page.getByText('模型：不保留区域',{exact:true})).toBeVisible();
 await expect(page.getByText(`局部含噪证据：${noise.evidence_count} 点`,{exact:true})).toBeVisible();
 await page.screenshot({path:output+'/noise-removed.png'});
 const real=meta.cells.find(c=>c.reference_obstacle&&c.x>20&&c.x<50&&c.y>20&&c.y<65&&meta.model[c.y*meta.width+c.x]===100);
 if(!real)throw Error('Missing preserved platform');await click(real);await expect(page.getByText('模型：保留区域',{exact:true})).toBeVisible();await expect(page.getByText('干净参考：原有障碍',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'参考标签',exact:true}).click();await page.screenshot({path:output+'/real-region.png'});
 await page.getByRole('button',{name:'完整场地',exact:true}).click();await page.screenshot({path:output+'/noisy-cloud.png'});
 await page.getByRole('button',{name:'去噪点云',exact:true}).click();
 const cloud=page.getByLabel('候选三维证据').locator('canvas');await expect(cloud).toBeVisible();const bounds=await cloud.boundingBox();await page.mouse.move(bounds.x+bounds.width*.6,bounds.y+bounds.height*.5);await page.mouse.down();await page.mouse.move(bounds.x+bounds.width*.7,bounds.y+bounds.height*.6,{steps:12});await page.mouse.up();
 await page.screenshot({path:output+'/denoised-cloud.png'});
 await page.getByRole('button',{name:'放大地图',exact:true}).click();await page.getByRole('button',{name:'适应场地',exact:true}).click();
 if(errors.length)throw Error(errors.join('\n'));
 const result={passed:true,url:'http://127.0.0.1:15173/experiments/obstacles',task:meta.task,weights_sha256:meta.weights_sha256,noise_points:meta.report.injected_noise_points,noise_cell:noise,preserved_cell:real,metrics:meta.report.field,page_errors:errors,screenshots:['noise-removed.png','real-region.png','noisy-cloud.png','denoised-cloud.png']};await fs.writeFile(output+'/report.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await browser.close();}
