import {addRobot} from './hierarchy.mjs';
// Scene writes are intercepted; this check never starts a simulation.
import {chromium,expect} from '@playwright/test';import {writeFile} from 'node:fs/promises';import assert from 'node:assert/strict';
const workspace=await (await fetch('http://127.0.0.1:17900/api/v1/project')).json();
let document={key:workspace.loaded_scene,revision:'content-1',document:{id:'content-test',world:null,robots:[],objects:[]}},writes=0;
const report={passed:false,errors:[],scope:'fixture-only additions, WebGL primitives, properties and saved reload'};
const browser=await chromium.launch({channel:'chromium',headless:true,args:['--enable-unsafe-swiftshader']});
try{const page=await browser.newPage({viewport:{width:1600,height:1100}});page.on('pageerror',e=>report.errors.push(e.message));
await page.route('**/api/v1/**',route=>{
 const request=route.request(),path=new URL(request.url()).pathname;
 const roots=['/api/v1/project','/api/v1/projects/'+encodeURIComponent(workspace.id)];
 if(roots.includes(path)&&request.method()==='GET')return route.fulfill({json:{...workspace,loaded_revision:document.revision}});
 if(roots.some(root=>path===root+'/scenes/'+encodeURIComponent(document.key))){
  if(request.method()==='PUT'){writes++;document={...document,revision:'content-'+(writes+1),document:request.postDataJSON().document};}
  else assert.equal(request.method(),'GET');
  return route.fulfill({json:document});
 }
 assert.equal(request.method(),'GET','Unexpected write: '+path);return route.continue();
});
await page.goto('http://127.0.0.1:15173/projects/'+workspace.id);
const hierarchy=page.getByLabel('层级面板');
const infantry=workspace.templates.find(t=>t.is_current!==false && t.definition_id==='infantry');assert(infantry);
await addRobot(page, infantry);
await expect(page.getByLabel('实例标识',{exact:true})).toHaveValue('robot-1');
await hierarchy.getByRole('button',{name:'robot-1',exact:true}).click({button:'right'});
await page.getByRole('menuitem',{name:'删除',exact:true}).click();
await expect(hierarchy.getByRole('button',{name:'robot-1',exact:true})).toHaveCount(0);
for(const label of ['箱体','球体','圆柱']){
 await hierarchy.press('Shift+F10');
 await page.getByRole('menuitem',{name:'添加'+label,exact:true}).click();
 await expect(page.getByLabel('物体标识',{exact:true})).toBeVisible();
}
await page.getByRole('button',{name:'box-1',exact:true}).click();await page.getByLabel('宽（m）',{exact:true}).fill('2');await page.getByLabel('X 位置（米）',{exact:true}).fill('1.25');await page.getByLabel('Z 旋转（°）',{exact:true}).fill('30');await page.getByLabel('固定物体',{exact:true}).uncheck();await page.getByLabel('质量（kg）',{exact:true}).fill('5');await expect(page.getByLabel('三维场景画布')).toBeVisible();await page.getByRole('button',{name:'显示全部对象',exact:true}).click();await page.waitForTimeout(500);await page.screenshot({path:'/tmp/arena-scene-content.png'});
const save=page.getByRole('button',{name:'保存场景',exact:true});await save.click();await expect(save).toHaveCount(0);await expect.poll(()=>writes).toBe(1);assert.equal(document.document.objects.length,3);assert.equal(document.document.robots.length,0);
const box=document.document.objects.find(o=>o.id==='box-1');assert.deepEqual(box.geometry,{kind:'box',size_m:[2,1,1]});assert.equal(box.mass_kg,5);assert.equal(box.translation_m[0],1.25);assert(Math.abs(box.yaw_rad-Math.PI/6)<1e-9);
await page.reload();await page.getByRole('button',{name:'box-1',exact:true}).click();await expect(page.getByLabel('质量（kg）',{exact:true})).toHaveValue('5');await expect(page.getByLabel('宽（m）',{exact:true})).toHaveValue('2');assert.deepEqual(report.errors,[]);Object.assign(report,{passed:true,writes,objects:document.document.objects,robotTemplateSelection:true});console.log(JSON.stringify(report));
}finally{await browser.close();await writeFile('/tmp/arena-scene-content-verification.json',JSON.stringify(report,null,2));}
