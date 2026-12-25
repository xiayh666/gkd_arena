import {firefox,expect} from '@playwright/test';
import fs from 'node:fs/promises';
const output='/tmp/arena-obstacle-visualization';await fs.mkdir(output,{recursive:true});
const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1600,height:1050}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:15173/experiments/obstacles');
 await expect(page.getByText('网络采样：128 点',{exact:true})).toBeVisible({timeout:30000});
 const map=page.getByLabel('二维候选交互地图'),cloud=page.getByLabel('候选三维证据').locator('canvas');
 await expect(cloud).toBeVisible();
 await page.screenshot({path:output+'/overview.png'});
 const meta=await(await page.request.get('http://127.0.0.1:15173/experiments/obstacles-v1/view.json')).json();
 const rect=await map.boundingBox();const scale=Math.min((rect.width-28)/meta.width,(rect.height-28)/meta.height),ox=rect.width/2-meta.width*scale/2,oy=rect.height/2-meta.height*scale/2;
 // Select a supported, confirmed candidate in the left interior structure.
 const cell=meta.cells.find(c=>c.plane&&c.x>20&&c.x<50&&c.y>20&&c.y<65&&meta.model[c.y*meta.width+c.x]===100);
 if(!cell)throw Error('No suitable real exported candidate');
 await map.click({position:{x:ox+(cell.x+.5)*scale,y:oy+(meta.height-cell.y-.5)*scale}});
 await expect(page.getByText(`局部原始证据：${cell.evidence_count} 点`,{exact:true})).toBeVisible();
 await expect(page.getByText('模型：确认障碍',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'放大地图',exact:true}).click();await page.getByRole('button',{name:'适应场地',exact:true}).click();
 await page.screenshot({path:output+'/candidate.png'});
 await page.getByRole('button',{name:'完整场地',exact:true}).click();
 const bounds=await cloud.boundingBox();await page.mouse.move(bounds.x+bounds.width*.6,bounds.y+bounds.height*.5);await page.mouse.down();await page.mouse.move(bounds.x+bounds.width*.7,bounds.y+bounds.height*.6,{steps:12});await page.mouse.up();
 await page.screenshot({path:output+'/whole-field.png'});
 await page.getByRole('button',{name:'局部',exact:true}).click();
 const empty=meta.hits.findIndex(v=>v===0),x=empty%meta.width,y=Math.floor(empty/meta.width);
 await map.click({position:{x:ox+(x+.5)*scale,y:oy+(meta.height-y-.5)*scale}});
 await expect(page.getByText('此处没有二维候选，不执行三维验证。',{exact:true})).toBeVisible();
 if(errors.length)throw Error(errors.join('\n'));
 const result={passed:true,source:'frozen experiment-v1 evidence and matching trained weights',candidates:meta.cells.length,points:meta.point_count,selected:cell,weights_sha256:meta.weights_sha256,page_errors:errors,screenshots:['overview.png','candidate.png','whole-field.png']};
 await fs.writeFile(output+'/report.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await browser.close();}
