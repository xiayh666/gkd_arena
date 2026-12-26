// Browser writes are intercepted; the formal catalog and model rendering are read-only.
import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const origin='http://127.0.0.1:15173',report={passed:false,errors:[],writesIntercepted:true};
const catalog=await(await fetch(origin+'/api/v1/catalog')).json();let robots=structuredClone(catalog.robots),writes=[];
const b=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
try{
 const page=await b.newPage({viewport:{width:1440,height:1000}});page.on('pageerror',e=>report.errors.push(String(e)));
 await page.route('**/api/v1/catalog',route=>route.fulfill({json:{...catalog,robots}}));
 await page.route('**/api/v1/robots**',route=>{const req=route.request(),path=new URL(req.url()).pathname;if(path.endsWith('/usage'))return route.fulfill({json:{revision:'fixture-r1',loaded:false,scenes:[]}});if(req.method()==='GET')return route.continue();writes.push(req.method());if(req.method()==='POST'){const body=req.postDataJSON();robots.push({...robots[0],definition_id:body.name,version:body.version,visual:undefined});return route.fulfill({json:{key:body.name+':'+body.version}});}if(req.method()==='DELETE'){robots=robots.filter(r=>r.definition_id!=='FixtureRobot');return route.fulfill({json:{deleted:true}});}return route.continue();});
 await page.goto(origin+'/robots');await page.getByRole('button',{name:'新建机器人',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByLabel('机器人名称',{exact:true}).fill('FixtureRobot');await dialog.getByRole('button',{name:'仅创建空白草稿',exact:true}).click();
 const card=page.getByRole('button',{name:/FixtureRobot/});await expect(card).toBeVisible();await page.locator('button[aria-label="管理机器人"][aria-description="FixtureRobot:1.0.0"]').click();
 await expect(page.getByRole('menuitem',{name:'新建机器人',exact:true})).toHaveCount(0);
 await page.getByRole('menuitem',{name:'删除机器人',exact:true}).click();await expect(page.getByRole('dialog')).toContainText('FixtureRobot:1.0.0');await page.getByRole('dialog').getByRole('button',{name:'删除',exact:true}).click();await expect(card).toHaveCount(0);await expect(page.getByRole('dialog')).toHaveCount(0);await page.waitForTimeout(400);
 await page.screenshot({path:'/tmp/arena-library-crud-directory.png'});assert.deepEqual(writes,['POST','DELETE']);assert.deepEqual(report.errors,[]);Object.assign(report,{passed:true,robotCreate:true,robotDelete:true,writes});
}finally{await b.close();await writeFile('/tmp/arena-library-crud-browser.json',JSON.stringify(report,null,2));}
