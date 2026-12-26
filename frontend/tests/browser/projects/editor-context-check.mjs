// Read public metadata; all project reads/writes below use browser-local fixtures.
import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile,mkdir} from 'node:fs/promises';
const origin='http://127.0.0.1:15173';
const get=async path=>{const response=await fetch(origin+'/api/v1/'+path);assert(response.ok);return response.json();};
const workspace=await get('project');const original=await get('project/scenes/'+encodeURIComponent(workspace.loaded_scene));
const source=structuredClone(original);source.document.objects=[{id:'context-box',geometry:{kind:'box',size_m:[1,1,1]},translation_m:[2,3,0.5],yaw_rad:0.4,color:'#8899aa',mass_kg:3}];
let saved=structuredClone(source),writes=0;
const report={passed:false,errors:[],scope:'Firefox cascaded editor menus; project writes intercepted; no simulation or control'};
const browser=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000}});page.setDefaultTimeout(25000);page.on('pageerror',error=>report.errors.push(error.message));
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/api/v1/project')return route.fulfill({json:workspace});
  if(path.startsWith('/api/v1/project/scenes/')){
   if(route.request().method()==='PUT'){
    writes++;saved={key:decodeURIComponent(path.split('/').at(-1)),revision:'fixture-'+writes,document:route.request().postDataJSON().document};
    return route.fulfill({json:saved});
   }
   assert.equal(route.request().method(),'GET','load/validate must not escape fixture');
   return route.fulfill({json:path.endsWith(encodeURIComponent(original.key))?source:saved});
  }
  if(route.request().method()!=='GET')throw Error('Unexpected write: '+path);
  return route.continue();
 });
 await page.goto(origin+'/projects');await page.getByRole('button',{name:new RegExp(workspace.id)}).click();
 const panel=page.getByLabel('层级面板');await expect(panel).toBeVisible();
 const row=name=>panel.getByRole('button',{name,exact:true});
 await row('context-box').click({button:'right'});await page.getByRole('menuitem',{name:'创建副本',exact:true}).click();
 await expect(row('context-box-1')).toBeVisible();
 await row('context-box').click({button:'right'});await page.getByRole('menuitem',{name:'复制',exact:true}).click();
 await row('context-box-1').click({button:'right'});await page.getByRole('menuitem',{name:'粘贴',exact:true}).click();await expect(row('context-box-2')).toBeVisible();
 await row('context-box-2').click({button:'right'});await page.getByRole('menuitem',{name:'重命名',exact:true}).click();
 await page.getByLabel('重命名实例').fill('renamed-box');await page.getByLabel('重命名实例').press('Enter');await expect(row('renamed-box')).toBeVisible();
 await row('renamed-box').click({button:'right'});await page.getByRole('menuitem',{name:'变换',exact:true}).hover();await page.getByRole('menuitem',{name:'重置位置和旋转',exact:true}).click();
 await row('context-box-1').click();await page.keyboard.press('Control+x');await expect(row('context-box-1')).toHaveCount(0);
 await panel.focus();await page.keyboard.press('Control+v');await expect(row('context-box-1')).toBeVisible();
 await row('context-box-1').click();await page.keyboard.press('Control+z');await expect(row('context-box-1')).toHaveCount(0);
 await panel.focus();await page.keyboard.press('Control+Shift+z');await expect(row('context-box-1')).toBeVisible();
 await row('context-box-1').click({button:'right'});await page.getByRole('menuitem',{name:'删除',exact:true}).click();await expect(row('context-box-1')).toHaveCount(0);
 await panel.click({button:'right',position:{x:10,y:panel?Math.min((await panel.boundingBox()).height-10,600):300}});
 await page.getByRole('menuitem',{name:'3D 物体',exact:true}).hover();await page.getByRole('menuitem',{name:'球体',exact:true}).click();await expect(row('sphere-1')).toBeVisible();
 // A current robot PROTO is reachable through the complete cascading chain.
 const current=workspace.templates.find(item=>item.is_current!==false);assert(current);
 await row('context-box').click({button:'right'});await page.getByRole('menuitem',{name:'添加机器人',exact:true}).hover();
 await page.getByRole('menuitem',{name:current.definition_id+(current.version?' · '+current.version:''),exact:true}).hover();
 await page.getByRole('menuitem',{name:current.variant_name||current.variant_id||'基础 PROTO',exact:true}).click();
 await page.getByRole('button',{name:'项目菜单',exact:true}).click();await page.getByRole('menuitem',{name:'保存场景',exact:true}).click();
 assert.equal(writes,1);assert(saved.document.objects.some(item=>item.id==='sphere-1'));
 const renamed=saved.document.objects.find(item=>item.id==='renamed-box');assert.deepEqual(renamed.translation_m,[0,0,0]);assert.equal(renamed.yaw_rad,0);assert.equal(renamed.mass_kg,3);
 const newRobot=saved.document.robots.at(-1);assert.equal(newRobot.template,current.key);assert.equal(newRobot.model_revision,current.model_revision??null);
 await page.getByRole('button',{name:'场景',exact:true}).click();const scenes=page.getByRole('dialog',{name:'场景管理'});
 await scenes.getByRole('button',{name:'管理场景 '+original.document.id,exact:true}).click();await page.getByRole('menuitem',{name:'复制为新场景',exact:true}).click();
 await page.getByLabel('场景标识').fill('context-copy');await page.getByRole('button',{name:'创建',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);
 await page.getByRole('button',{name:'项目菜单',exact:true}).click();await page.getByRole('menuitem',{name:'保存场景',exact:true}).click();
 assert.equal(writes,2);assert.equal(saved.key,'context-copy');assert.deepEqual(saved.document.world,source.document.world);assert.deepEqual(saved.document.robots,source.document.robots);
 // Check cascading menu placement at the bottom right of the viewport.
 await page.getByRole('tab',{name:'层级',exact:true}).click();await row('context-box').click({button:'right'});await page.getByRole('menuitem',{name:'3D 物体',exact:true}).focus();await page.keyboard.press('ArrowRight');
 for(const menu of await page.getByRole('menu').all()){const bounds=await menu.boundingBox();assert(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=1601&&bounds.y+bounds.height<=1001);}
 await page.waitForTimeout(350);const parentBounds=await page.getByRole('menuitem',{name:'3D 物体',exact:true}).boundingBox();const childBounds=await page.getByRole('menuitem',{name:'箱体',exact:true}).boundingBox();assert(childBounds.x>=parentBounds.x+parentBounds.width-1||childBounds.x+childBounds.width<=parentBounds.x+1,'submenu must not overlap parent column');await page.screenshot({path:'/tmp/arena-editor-context.png'});
 await page.keyboard.press('Escape');await page.keyboard.press('Escape');
 await row('context-copy').click({button:'right'});await expect(page.getByRole('menuitem',{name:'保存场景',exact:true})).toBeVisible();await expect(page.getByRole('menuitem',{name:'删除',exact:true})).toHaveCount(0);await page.keyboard.press('Escape');
 const world=panel.getByRole('button',{name:/^场地/});await world.click({button:'right'});await page.getByRole('menuitem',{name:'场地属性',exact:true}).click();await expect(page.getByText('资源指纹',{exact:true})).toBeVisible();
 const robotId=source.document.robots[0]?.id;
 if(robotId){await row(robotId).click({button:'right'});await page.getByRole('menuitem',{name:'机器人',exact:true}).hover();await page.getByRole('menuitem',{name:'切换 PROTO',exact:true}).hover();await expect(page.getByRole('menuitem',{name:/基础 PROTO|default|sentry|默认/}).first()).toBeVisible();}
 assert.deepEqual(report.errors,[]);
 Object.assign(report,{passed:true,writes,instanceCopyPasteRenameDelete:true,resetTransform:true,createGeometry:true,exactRobotProto:true,sceneCopyPreservesContent:true,keyboardAndViewportBounds:true,cutPasteAndUndoRedoShortcuts:true,sceneRootAndWorldContext:true,robotProtoMenu:true});console.log(JSON.stringify(report,null,2));
}finally{await browser.close();await mkdir(new URL('../../../../doc/editor-context-menu/',import.meta.url),{recursive:true});await writeFile(new URL('../../../../doc/editor-context-menu/verification.json',import.meta.url),JSON.stringify(report,null,2)+'\n');}
