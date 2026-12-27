// UI-only browser verification; fixture writes are intercepted, robot files stay untouched.
import {chromium,expect} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const server=await fetch('http://127.0.0.1:17900/api/v1/definitions/infantry:1.0.3/variants');assert(server.ok);const base=(await server.json())[0];
let custom={...base,id:'panel-fixture',revision:'panel-1',spec:{...base.spec,name:'测试 PROTO'}};
// Seven options exercise filtering, which is hidden on shorter lists.
const additional=Array.from({length:5},(_,i)=>({...base,id:'extra-'+i,spec:{...base.spec,name:'配置 '+i}}));
const browser=await chromium.launch({channel:'chromium',headless:true,args:['--enable-unsafe-swiftshader']});
const errors=[],report={passed:false,scope:'header order and PROTO management panel; fixture API writes intercepted',errors};
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000}});page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/v1/definitions/*/variants**',async route=>{
  if(route.request().method()==='PUT'){const body=route.request().postDataJSON();custom={...custom,revision:'panel-2',spec:body.spec};await route.fulfill({json:custom});}
  else await route.fulfill({json:[base,custom,...additional]});
 });
 await page.goto('http://127.0.0.1:15173/robots/infantry%3A1.0.3');
 const header=page.getByLabel('机器人编辑器顶栏'),trigger=header.getByRole('button',{name:'PROTO',exact:true,includeHidden:true});await expect(trigger).toBeEnabled();console.log('header ready');
 const back=await header.getByRole('button',{name:'返回机器人'}).boundingBox(),name=await header.getByRole('heading',{name:'infantry',exact:true}).boundingBox(),proto=await trigger.boundingBox(),
  view=await header.getByRole('button',{name:'视图',exact:true}).boundingBox(),
  tabs=await header.getByRole('tablist',{name:'机器人模块分类'}).boundingBox();
 assert(back.x+back.width<=name.x);assert(name.x+name.width<=proto.x);assert(proto.x+proto.width<=view.x);assert(view.x+view.width<=tabs.x);
 console.log('header order passed');await trigger.click();const panel=page.getByRole('dialog',{name:'PROTO 管理'});await expect(panel).toBeVisible();
 await expect(panel.getByLabel('搜索 PROTO')).toBeVisible();await expect(panel.getByRole('button',{name:'复制当前 PROTO'})).toHaveCount(0);await expect(panel.getByText('默认',{exact:true})).toHaveCount(0);
 const box=await panel.boundingBox();assert(box.y>=proto.y+proto.height);assert.equal(await panel.evaluate(el=>getComputedStyle(el).borderRadius),'12px');
 await page.getByLabel('搜索 PROTO').fill('测试');await expect(panel.getByRole('button',{name:'测试 PROTO',exact:true})).toBeVisible();await expect(panel.getByRole('button',{name:'默认配置'})).toHaveCount(0);
 console.log('search passed');await page.getByLabel('管理 PROTO 测试 PROTO').click();await page.getByRole('menuitem',{name:'重命名',exact:true}).click();
 await page.getByLabel('PROTO 名称').fill('轻量 PROTO');await page.getByLabel('PROTO 名称').press('Enter');
 await expect.poll(()=>custom.spec.name).toBe('轻量 PROTO');assert((await trigger.textContent()).includes('轻量 PROTO'));
 await page.getByLabel('搜索 PROTO').fill('');await expect(panel.getByRole('button',{name:'轻量 PROTO',exact:true})).toBeVisible();
 console.log('rename passed');await page.screenshot({path:'/tmp/arena-proto-management-panel.png'});
 await page.keyboard.press('Escape');await expect(panel).not.toBeVisible();await expect(trigger).toBeFocused();
 assert.deepEqual(errors,[]);report.passed=true;report.header={back,name,proto,view,tabs};report.panel=box;
 console.log(JSON.stringify(report,null,2));
}finally{await browser.close();await writeFile('/tmp/arena-proto-management-panel.json',JSON.stringify(report,null,2));}
