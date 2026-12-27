// Read-only acceptance of official product data, authored materials and real WebGL.
import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const origin=process.env.ARENA_WEB_URL||'http://127.0.0.1:15173';
const root=new URL('../../../../',import.meta.url);
const products=JSON.parse(await readFile(new URL('../../../src/devices/damiao-products.json',import.meta.url)));
const sources=JSON.parse(await readFile(new URL('tools/devices/damiao-sources.json',root)));
const report={passed:false,errors:[],failedResponses:[],products:[]};
const browser=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
try{
 const page=await browser.newPage({viewport:{width:1440,height:960}});page.setDefaultTimeout(60000);
 page.on('pageerror',error=>report.errors.push(error.message));
 page.on('response',response=>{if(response.status()>=400)report.failedResponses.push({url:response.url(),status:response.status()});});
 for(const product of products){
  const source=sources.find(s=>s.key===product.key);
  const bytes=await readFile(new URL('frontend/public/assets/devices/'+product.key+'.glb',root));
  const gltf=JSON.parse(bytes.subarray(20,20+bytes.readUInt32LE(12)));
  const metadata=JSON.parse(await readFile(new URL('frontend/public/assets/devices/'+product.key+'.json',root)));
  assert.equal(metadata.source_sha256,source.cad.sha256);
  assert.equal(metadata.glb_sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.equal(metadata.omitted_faces,0);
  for(const material of ['black','silver'])assert(gltf.materials.some(m=>m.name===material),product.key+' missing '+material);
  assert(gltf.meshes.every(mesh=>mesh.primitives.every(p=>p.attributes.NORMAL!==undefined)));
  const expectedHeight={'dm-j4310':.046,'dm-j4340':.0533,'dm-j8009p':.0617}[product.key];
  assert(Math.abs(metadata.bounds_m[1][1]-metadata.bounds_m[0][1]-expectedHeight)<.001);
  await page.goto(origin+'/devices/'+product.models[0]);
  const canvas=page.getByLabel('电机三维模型',{exact:true});
  await expect(canvas).toHaveAttribute('data-ready','true');
  await expect(canvas).toHaveAttribute('data-model-source',product.model);
  await expect(page.getByRole('heading',{name:'厂家性能规格',exact:true})).toBeVisible();
  await expect(page.getByText(product.specifications[0].rows.find(r=>r.label==='额定扭矩').value,{exact:true})).toBeVisible();
  await expect(page.getByText('输出轴',{exact:true})).toBeVisible();
  await expect(page.getByText('由机器人组件逐台设置',{exact:true})).toBeVisible();
  await expect(page.getByLabel('速度指令上限（rad/s）',{exact:true})).toHaveAttribute('readonly','');
  await expect(page.getByLabel('输出轴峰值（N·m）',{exact:true})).toHaveValue(
    String({'dm-j4310':7,'dm-j4340':27,'dm-j8009p':40}[product.key]));
  const box=await canvas.boundingBox(),before=await canvas.getAttribute('data-camera-position');
  await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);await page.mouse.down();
  await page.mouse.move(box.x+box.width*.65,box.y+box.height*.53,{steps:12});await page.mouse.up();
  await expect(canvas).not.toHaveAttribute('data-camera-position',before);
  await page.screenshot({path:'/tmp/arena-device-'+product.key+'.png'});
  await page.getByRole('tab',{name:'资料',exact:true}).click();
  const photo=page.getByRole('img',{name:product.name+' 产品图',exact:true});
  await expect(photo).toBeVisible();
  await expect.poll(()=>photo.evaluate(img=>img.complete&&img.naturalWidth>0)).toBe(true);
  await expect(page.getByRole('link',{name:'官方产品页面',exact:true})).toHaveAttribute('href',product.source);
  const manual=page.getByRole('link',{name:'中文使用手册 · '+product.manualVersion,exact:true});
  await expect(manual).toHaveAttribute('href',product.manual);await manual.scrollIntoViewIfNeeded();
  await expect(page.getByRole('link',{name:'尺寸与安装图',exact:true})).toHaveAttribute('href',product.documents.find(d=>d.label==='尺寸与安装图').url);
  await expect(page.getByText('该型号尚未关联已核实的官方资料',{exact:true})).toHaveCount(0);
  await expect(page.getByText('尚未关联已核实的三维模型',{exact:true})).toHaveCount(0);
  await page.screenshot({path:'/tmp/arena-device-'+product.key+'-documents.png'});
  report.products.push({model:product.models[0],triangles:metadata.triangles,materials:['black','silver'],specificationRows:product.specifications.reduce((n,g)=>n+g.rows.length,0),manual:product.manualVersion,webgl:true,rotation:true,sourceHashesVerified:true});
 }
 await page.goto(origin+'/devices');
 await page.getByPlaceholder('搜索电机型号').fill('DM_J');
 for(const product of products){
  const card=page.getByRole('button',{name:product.models[0],exact:true});
  await card.scrollIntoViewIfNeeded();
  await expect(card.locator('canvas[data-preview-ready]')).toHaveAttribute('data-preview-ready','true',{timeout:120000});
 }
 await page.screenshot({path:'/tmp/arena-damiao-device-cards.png'});
 report.renderedCards=true;
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.failedResponses,[]);report.passed=true;
 console.log(JSON.stringify(report));
}finally{await browser.close();await writeFile('/tmp/arena-damiao-devices-verification.json',JSON.stringify(report,null,2)+'\n');}
