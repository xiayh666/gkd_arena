// Fresh browser context, fictitious device. No SSH connection or API writes.
import {chromium, firefox, expect} from '@playwright/test';
import assert from 'node:assert/strict';

const browser=process.env.BROWSER==='firefox'
  ?await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}})
  :await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,args:['--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:1480,height:910},reducedMotion:'reduce'});
page.setDefaultTimeout(15000);
const base='http://127.0.0.1:15173';
const errors=[],writes=[],agentConnections=[];
const role=(role,name)=>page.getByRole(role,{name,exact:true});
const button=name=>role('button',name);
const menu=name=>role('menuitem',name);
const slot=role('treeitem','计算设备 车载 NUC');
const pick=role('combobox','绑定设备');
const shot=async name=>{
  if(process.env.ARENA_SCREENSHOTS)await page.screenshot({path:process.env.ARENA_SCREENSHOTS+'/nuc-'+name+'.png'});
};
page.on('pageerror',e=>errors.push(e.message));
page.on('websocket',socket=>{if(socket.url().includes('fixture.invalid'))agentConnections.push('unexpected connection');});
await page.route('**/api/**',route=>{
  if(!['GET','HEAD'].includes(route.request().method())){
    writes.push(new URL(route.request().url()).pathname);
    return route.abort();
  }
  return route.continue();
});
try{
  await page.goto(base+'/robots/infantry%3A1.0.3');
  await expect(slot).toBeVisible();
  await expect(role('tab','设备')).toHaveCount(0);
  await expect(pick).toHaveCount(0);
  await slot.click();
  await expect(pick).toHaveText('未挂载');
  await button('添加 NUC').click();
  await expect(page.getByLabel('Agent 端口')).toHaveValue('17904');
  await page.getByLabel('设备名称').fill('NUC fixture');
  await page.getByLabel('IP 或主机名').fill('fixture.invalid');
  await page.getByLabel('SSH 用户名').fill('fixture');
  await page.getByLabel('SSH 密码').fill(crypto.randomUUID());
  await button('添加').click();
  await expect(pick).toHaveText('NUC fixture');
  await expect(slot).toContainText('NUC fixture');
  await expect(role('region','连接信息')).toContainText('fixture.invalid');
  await shot('bound');
  await button('编辑 NUC').click();
  await page.getByLabel('设备名称').fill('NUC test');
  await button('保存').click();
  await expect(slot).toContainText('NUC test');
  await page.reload();
  await expect(slot).toContainText('NUC test');
  await slot.click();
  await expect(pick).toHaveText('NUC test');
  await page.goto(base+'/projects/heavy');
  await button('视图').click();
  for (const name of ['电机监测','CAN 监视','SSH 终端','快捷指令']) {
    await expect(menu(name)).toBeVisible();
  }
  await menu('SSH 终端').click();
  await expect(role('region','SSH 终端面板')).toContainText('NUC test');
  await expect(button('连接 SSH')).toBeVisible();
  await expect(button('添加 NUC')).toHaveCount(0);
  await expect(button('编辑 NUC')).toHaveCount(0);
  await page.goto(base+'/robots/infantry%3A1.0.3');
  await slot.click();
  await expect(pick).toHaveText('NUC test');
  await pick.click();
  await role('option','未挂载').click();
  await expect(slot).toContainText('未挂载');
  await pick.click();
  await role('option','NUC test').click();
  await expect(slot).toContainText('NUC test');
  await page.setViewportSize({width:1120,height:742});
  await shot('small');
  assert.deepEqual(errors,[]);
  assert.deepEqual(agentConnections,[]);
  assert.deepEqual(writes,[]);
  console.log(browser.browserType().name(),'NUC module, add, edit, reload, debug selection, unmount and reuse passed');
} catch(e) {
  await shot('failed').catch(()=>{});
  throw e;
} finally {
  await browser.close();
}
