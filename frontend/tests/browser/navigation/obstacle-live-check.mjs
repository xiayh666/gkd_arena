import {firefox,expect} from '@playwright/test';
import fs from 'node:fs/promises';
const out='/tmp/arena-obstacle-live';await fs.mkdir(out,{recursive:true});
const read=async response=>{if(!response.ok())throw Error('HTTP '+response.status());const buffer=await response.body(),n=buffer.readUInt32LE(4);return JSON.parse(buffer.subarray(16,16+n).toString());};
const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1600,height:1100}}),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.url().endsWith('/api/v1/experiments/obstacles/simulate'))console.log('simulate',r.postData());});
 await page.addInitScript(()=>{window.__simulations=[];const original=window.fetch;window.fetch=async(...args)=>{const response=await original(...args);if(String(args[0]).endsWith('/api/v1/experiments/obstacles/simulate')&&response.ok){const copy=response.clone();void copy.arrayBuffer().then(bytes=>{const size=new DataView(bytes).getUint32(4,true);window.__simulations.push(JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,16,size))));});}return response;};});
 await page.route('**/api/v1/experiments/obstacles/simulate',async route=>{const response=await route.fetch({url:'http://127.0.0.1:17902/api/v1/experiments/obstacles/simulate',timeout:40000});await route.fulfill({response});});
 await page.goto('http://127.0.0.1:15173/experiments/obstacles');await expect(page.getByRole('button',{name:'重新随机',exact:true})).toBeEnabled({timeout:30000});
 const run=async action=>{const before=await page.evaluate(()=>window.__simulations.length);const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/experiments/obstacles/simulate')&&r.request().method()==='POST',{timeout:40000});await action();expect((await response).status()).toBe(200);await expect.poll(()=>page.evaluate(()=>window.__simulations.length),{timeout:20000}).toBe(before+1);await expect(page.getByRole('button',{name:'重新随机',exact:true})).toBeEnabled({timeout:15000});return page.evaluate(()=>window.__simulations.at(-1));};
 const first=await run(()=>page.getByRole('button',{name:'重新随机',exact:true}).click());
 const second=await run(()=>page.getByRole('button',{name:'重新随机',exact:true}).click());
 expect(first.generation.seed).not.toBe(second.generation.seed);expect(first.generation.noise_sha256).not.toBe(second.generation.noise_sha256);expect(first.geometry).toEqual(second.geometry);expect(first.weights_sha256).toBe(second.weights_sha256);
 const input=page.getByRole('spinbutton',{name:'噪点密度数值'});
 const zero=await run(async()=>{await input.fill('0');await input.press('Enter');});expect(zero.generation.noise_count).toBe(0);
 await page.screenshot({path:out+'/zero.png'});
 const dense=await run(async()=>{await input.fill('120');await input.press('Enter');});expect(dense.generation.noise_count).toBe(Math.round(120*108.36));expect(dense.geometry).toEqual(zero.geometry);expect(dense.point_count-zero.point_count).toBe(dense.generation.noise_count);
 await page.getByRole('button',{name:'完整场地',exact:true}).click();await page.screenshot({path:out+'/dense.png'});
 await page.getByRole('button',{name:'去噪点云',exact:true}).click();await page.screenshot({path:out+'/cleaned.png'});
 // Same density and seed must reproduce the noise, candidates and model output.
 const endpoint='http://127.0.0.1:17902/api/v1/experiments/obstacles/simulate';
 const repeat=await read(await page.request.post(endpoint,{data:{density:120,seed:dense.generation.seed}}));expect(repeat.generation.noise_sha256).toBe(dense.generation.noise_sha256);expect(repeat.hits).toEqual(dense.hits);expect(repeat.model).toEqual(dense.model);
 const invalid=await page.request.post(endpoint,{data:{density:201,seed:1}});expect(invalid.status()).toBe(400);
 const work=page.request.post(endpoint,{data:{density:200,seed:5}});await new Promise(r=>setTimeout(r,150));const concurrent=await page.request.post(endpoint,{data:{density:40,seed:6}});expect(concurrent.status()).toBe(429);const maximum=await read(await work);expect(maximum.generation.noise_count).toBe(21672);
 if(errors.length)throw Error(errors.join('\n'));
 await fs.writeFile(out+'/report.json',JSON.stringify({passed:true,first:first.generation,second:second.generation,zero:zero.generation,dense:dense.generation,maximum:maximum.generation,deterministic_replay:true,reference_unchanged:true,weights_sha256:dense.weights_sha256,invalid_status:invalid.status(),concurrent_status:concurrent.status(),page_errors:errors},null,2));console.log('passed live random, density 0/120/200, repeatability, concurrency, WebGL, no errors');
}finally{await browser.close();}
