// Uses the running workbench read-only; all browser variant writes are intercepted.
import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';

const origin=process.env.ARENA_URL||'http://127.0.0.1:17900';
const endpoint='/api/v1/definitions/infantry%3A1.0.3/variants';
const response=await fetch(origin+endpoint);
assert(response.ok);
const base=(await response.json()).find(variant=>variant.id==='default');
assert(base);
const custom={...base,id:'mock-current',spec:{...base.spec,name:'已有改色配置',colors:{...base.spec.colors,browser_fixture:'#123456'}}};
const variants=[base,custom,...Array.from({length:12},(_,i)=>({...base,id:'mock-'+i,spec:{...base.spec,name:'验收项 '+i}}))];
const writes=[],errors=[];
const browser=await chromium.launch({channel:'chromium',headless:true});
try{
 const page=await browser.newPage({reducedMotion:'reduce'});
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*.glb',route=>route.abort());
 await page.route('**/api/v1/definitions/*/variants**',async route=>{
  const req=route.request();
  if(req.method()==='GET')return route.fulfill({json:variants});
  assert.equal(req.method(),'PUT');
  const body=req.postDataJSON();
  writes.push(body);
  const saved={...base,id:req.url().split('/').pop(),revision:'mock-new',spec:body.spec};
  variants.push(saved);
  return route.fulfill({json:saved});
 });
 await page.goto(origin+'/robots/infantry%3A1.0.3');
 const proto=page.getByRole('button',{name:'PROTO',exact:true});
 await proto.click();
 const add=page.getByRole('button',{name:'添加 PROTO',exact:true});
 const list=page.getByRole('list',{name:'PROTO 列表'});
 await expect(add).toBeVisible();
 await expect.poll(()=>add.evaluate(el=>el.closest('.MuiPopover-paper').style.transform)).toBe('none');
 const rowStyle=locator=>locator.evaluate(el=>{
  const style=getComputedStyle(el),text=el.querySelector('.MuiListItemText-primary'),label=getComputedStyle(text),icon=el.querySelector('svg');
  return {height:style.height,radius:style.borderRadius,labelX:text.getBoundingClientRect().x,iconX:icon.getBoundingClientRect().x,fontSize:label.fontSize,fontWeight:label.fontWeight,color:label.color};
 });
 assert.deepEqual(await rowStyle(add),await rowStyle(list.getByRole('button',{name:'已有改色配置',exact:true})));
 const before=(await add.boundingBox()).y;
 const scrolled=await list.evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollTop;});
 assert(scrolled>0);
 assert(Math.abs((await add.boundingBox()).y-before)<1);
 await add.click();
 const dialog=page.getByRole('dialog',{name:'新建 PROTO'});
 const name=dialog.getByRole('textbox',{name:/PROTO 名称/});
 await expect(name).toBeFocused();
 await name.fill('不会写入');
 await name.press('Escape');
 await expect(dialog).toHaveCount(0);
 await expect(add).toBeFocused();
 assert.equal(writes.length,0);
 await add.click();
 await expect(dialog.getByLabel('来源配置')).toHaveValue('default');
 await dialog.getByLabel('来源配置').selectOption(custom.id);
 await name.fill('窗口验收配置');
 await name.press('Enter');
 await expect(dialog).toHaveCount(0);
 await expect(page.getByRole('button',{name:'窗口验收配置',exact:true})).toHaveClass(/Mui-selected/);
 assert.deepEqual(writes,[{revision:null,spec:{...custom.spec,name:'窗口验收配置'}}]);
 await page.reload();
 await expect(proto).toHaveText('窗口验收配置');
 assert.deepEqual(errors,[]);
 console.log('Chromium: fixed footer, modal focus, Escape cancellation, Enter creation with selected source, reload, 0 page errors');
}finally{await browser.close();}
