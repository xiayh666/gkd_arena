// UI fixture intercepts writes; no changes to installed robot resources.
import {chromium,expect} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const response=await fetch('http://127.0.0.1:17900/api/v1/definitions/infantry:1.0.3/variants');assert(response.ok);const base=(await response.json())[0];
let custom={...base,id:'parts-fixture',revision:'parts-1',spec:{...base.spec,name:'部件选择验收',parts:{}}},writes=0;
const browser=await chromium.launch({channel:'chromium',headless:true,args:['--enable-unsafe-swiftshader']});const errors=[],report={passed:false,errors,scope:'checkbox and actual WebGL model multi-picking; API writes intercepted'};
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000}});page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/v1/definitions/*/variants**',async route=>{if(route.request().method()==='PUT'){writes++;const body=route.request().postDataJSON();custom={...custom,revision:'parts-'+(writes+1),spec:body.spec};await route.fulfill({json:custom});}else await route.fulfill({json:[base,custom]});});
 await page.goto('http://127.0.0.1:15173/robots/infantry%3A1.0.3');await page.getByRole('button',{name:'PROTO',exact:true}).click();await page.getByRole('button',{name:'部件选择验收',exact:true}).click();await page.keyboard.press('Escape');
 await page.getByRole('treeitem',{name:'电机 left_front_motor',exact:true}).click();
 const chassis='CHASSIS_0_VISUAL',yaw='YAW_0_VISUAL';await page.getByRole('checkbox',{name:chassis,exact:true}).check();await page.getByRole('checkbox',{name:yaw,exact:true}).check();
 await expect.poll(()=>custom.spec.parts?.['motor:left_front_motor']||[]).toContain(yaw);
 const canvas=page.getByLabel('机器人模型画布');await expect(canvas).toHaveAttribute('data-ready','true',{timeout:120000});
 await page.getByRole('switch',{name:'在模型上多选'}).check();await expect(canvas).toHaveAttribute('data-editing-parts','true');
 const box=await canvas.boundingBox();console.log('silhouette',await canvas.getAttribute('data-silhouette'));let picked=null;
 for(const [x,y] of [[.5,.55],[.5,.65],[.6,.65],[.4,.65],[.6,.55],[.4,.55]]){
  const before=await canvas.getAttribute('data-selected-parts');await page.mouse.click(box.x+box.width*x,box.y+box.height*y);
  await page.waitForTimeout(700);const after=await canvas.getAttribute('data-selected-parts');
  if(before!==after){picked=await canvas.getAttribute('data-last-picked-part');break;}
 }
 assert(picked,'actual mesh picking must toggle a model part');
 await expect.poll(()=>custom.spec.parts?.['motor:left_front_motor']?.slice().sort().join(','),{timeout:10000}).toBe(JSON.parse(await canvas.getAttribute('data-selected-parts')).slice().sort().join(','));
 const saved=[...custom.spec.parts['motor:left_front_motor']];assert(writes>0);
 await page.reload();await expect(page.getByLabel('机器人模型画布')).toHaveAttribute('data-ready','true',{timeout:120000});await page.getByRole('treeitem',{name:'电机 left_front_motor',exact:true}).click();
 for(const node of saved)await expect(page.getByRole('checkbox',{name:node,exact:true})).toBeChecked({checked:saved.includes(node)});
 await page.getByRole('tab',{name:'外观',exact:true}).click();await page.getByRole('treeitem',{name:'外观 chassis',exact:true}).click();await page.getByRole('checkbox',{name:yaw,exact:true}).check();
 await page.getByLabel('颜色',{exact:true}).fill('#804020');await expect.poll(()=>custom.spec.mesh_colors?.[yaw]).toBe('#804020');assert.equal(custom.spec.mesh_colors?.[chassis],'#804020');
 assert.deepEqual(errors,[]);report.passed=true;Object.assign(report,{picked,saved_parts:saved,writes,appearance_applies_to_all_selected_parts:true});console.log(JSON.stringify(report,null,2));
}finally{await browser.close();await writeFile('/tmp/arena-model-parts-browser.json',JSON.stringify(report,null,2));}
