// Management UI verification; fixture responses intercept all model writes.
import {chromium,expect} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const r=await fetch('http://127.0.0.1:17900/api/v1/definitions/infantry:1.0.3/variants');assert(r.ok);const base=(await r.json())[0];let custom={...base,id:'entry-fixture',revision:'entry-1',spec:{...base.spec,name:'条目验收',entries:{},parts:{'camera:vision_camera':['CHASSIS_0_VISUAL']}}},writes=0;
const browser=await chromium.launch({channel:'chromium',headless:true,args:['--enable-unsafe-swiftshader']});const errors=[],report={passed:false,errors,scope:'original camera rename, deletion, association cleanup and reload; API writes intercepted'};
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000}});page.on('pageerror',e=>errors.push(e.message));
 // Avoid expensive 3D rendering in this management-only check; mesh picking has separate verification.
 await page.route('**/*.glb',route=>route.fulfill({status:503,body:'management-only fixture'}));
 await page.route('**/api/v1/definitions/*/variants**',async route=>{if(route.request().method()==='PUT'){writes++;const body=route.request().postDataJSON();custom={...custom,revision:'entry-'+(writes+1),spec:body.spec};await route.fulfill({json:custom});}else await route.fulfill({json:[base,custom]});});
 await page.goto('http://127.0.0.1:15173/robots/infantry%3A1.0.3');await page.getByRole('button',{name:'PROTO',exact:true}).click();await page.getByRole('button',{name:'条目验收',exact:true}).click();await page.keyboard.press('Escape');
 const original=page.getByRole('treeitem',{name:'相机 相机',exact:true});await expect(original).toBeVisible();
 await original.click({button:'right'});await page.getByRole('menuitem',{name:'重命名',exact:true}).click();
 const name=page.getByLabel('组件名称',{exact:true});await name.fill('前视相机');await name.press('Enter');
 await expect(page.getByRole('treeitem',{name:'相机 前视相机',exact:true})).toBeVisible();
 await expect.poll(()=>custom.spec.component_names?.['camera:vision_camera']).toBe('前视相机');
 await page.reload();const renamed=page.getByRole('treeitem',{name:'相机 前视相机',exact:true});await expect(renamed).toBeVisible();
 await renamed.click({button:'right'});await page.getByRole('menuitem',{name:'删除条目',exact:true}).click();
 await expect(renamed).toHaveCount(0);await expect.poll(()=>custom.spec.removed_components).toContain('camera:vision_camera');
 assert.equal(custom.spec.parts['camera:vision_camera'],undefined);assert.equal(custom.spec.component_names['camera:vision_camera'],undefined);
 await page.reload();await expect(page.getByRole('button',{name:'PROTO',exact:true})).toBeVisible();await expect(page.getByRole('treeitem',{name:'相机 相机',exact:true})).toHaveCount(0);await expect(page.getByRole('treeitem',{name:'相机 前视相机',exact:true})).toHaveCount(0);
 assert.deepEqual(errors,[]);Object.assign(report,{passed:true,spec:custom.spec,writes});console.log(JSON.stringify(report,null,2));
}finally{await browser.close();await writeFile('/tmp/arena-component-actions-browser.json',JSON.stringify(report,null,2));}
