// Formal API is read-only; all creation requests are intercepted in this browser check.
import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const origin='http://127.0.0.1:15173',report={passed:false,errors:[],writes:[],productionWrites:false};
const b=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
try{
 const p=await b.newPage({viewport:{width:1440,height:1000}});p.on('pageerror',e=>report.errors.push(String(e)));
 await p.route('**/api/v1/**',route=>{if(['GET','HEAD'].includes(route.request().method()))return route.continue();report.writes.push(route.request().postDataJSON());return route.fulfill({json:{}});});
 await p.goto(origin+'/devices/M9025');const canvas=p.locator('canvas[data-model-source*="lkm-mf9025.glb"][data-ready="true"]');await expect(canvas).toBeVisible({timeout:45000});await p.waitForTimeout(500);await p.screenshot({path:'/tmp/arena-mf9025.png'});report.actualModel=true;
 await p.getByRole('tab',{name:'资料',exact:true}).click();await expect(p.getByRole('link',{name:'产品配套三维模型 · AIFITLAB'})).toBeVisible();
 await p.getByRole('button',{name:'返回设备',exact:true}).click();
 await p.getByRole('button',{name:'型号库',exact:true}).click();
 await expect(p.getByRole('menuitem',{name:'删除型号',exact:true})).toHaveCount(0);
 await p.getByRole('menuitem',{name:'新建型号',exact:true}).click();let d=p.getByRole('dialog');await expect(d.getByLabel('命令上限',{exact:true})).toHaveValue('');await expect(d.getByLabel('减速比',{exact:true})).toHaveValue('');await expect(d.getByRole('combobox',{name:'协议',exact:true})).toHaveText('');await expect(d.getByLabel('参数来源',{exact:true})).toHaveValue('');await expect(d.getByRole('button',{name:'创建',exact:true})).toBeDisabled();await p.screenshot({path:'/tmp/arena-new-device-blank.png'});await d.getByRole('button',{name:'取消',exact:true}).click();report.blankDevice=true;
 await p.goto(origin+'/robots');await p.getByRole('button',{name:'新建机器人',exact:true}).click();d=p.getByRole('dialog');await expect(d.getByLabel('基于机器人',{exact:true})).toHaveCount(0);await d.getByLabel('机器人名称',{exact:true}).fill('BlankBrowserFixture');await p.screenshot({path:'/tmp/arena-new-robot-blank.png'});await d.getByRole('button',{name:'仅创建空白草稿',exact:true}).click();await expect(d).toHaveCount(0);assert.deepEqual(report.writes,[{name:'BlankBrowserFixture',version:'1.0.0'}]);report.blankRobot=true;assert.deepEqual(report.errors,[]);report.passed=true;
}finally{await b.close();await writeFile('doc/library-crud/blank-browser-verification.json',JSON.stringify(report,null,2)+'\n');}
