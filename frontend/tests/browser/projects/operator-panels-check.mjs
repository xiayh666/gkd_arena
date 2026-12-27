// Read-only browser verification against a local editor with the Heavy scene loaded.
// The simulated receiver and all feedback stay in this fresh browser context.
import {chromium, firefox, expect} from '@playwright/test';
import assert from 'node:assert/strict';

const browser = process.env.BROWSER === 'firefox'
  ? await firefox.launch({headless:true, firefoxUserPrefs:{'webgl.force-enabled':true}})
  : await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,
      args:['--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:1500,height:890},reducedMotion:'reduce'});
page.setDefaultTimeout(12000);
const errors=[], writes=[], actions=[];
const joints=Object.fromEntries(['left','right'].flatMap(side=>
  ['base','shoulder','elbow','wrist'].map(axis=>['arm_'+side+'_'+axis,0])));
const button=name=>page.getByRole('button',{name,exact:true});
const menu=name=>page.getByRole('menuitem',{name,exact:true});
const panel=name=>page.getByRole('region',{name:name+'面板',exact:true});
const open=async name=>{
  await button(name).click();
  await expect(panel(name)).toBeVisible();
};
const close=async name=>{
  await page.getByRole('tab',{name,exact:true}).click({button:'right'});
  await menu('关闭').click();
  await expect(panel(name)).not.toBeVisible();
};
const shot=async name=>{
  if(process.env.ARENA_SCREENSHOTS)await page.screenshot({path:process.env.ARENA_SCREENSHOTS+'/local-'+name+'.png'});
};
page.on('pageerror',error=>errors.push(error.message));
await page.route('**/api/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname;
  if(path.endsWith('/status')&&req.method()==='GET'){
    const response=await route.fetch();
    const data=await response.json();
    data.scene.phase='running';
    data.scene.physics_running=true;
    for(const robot of data.scene.robots)Object.assign(robot,{
      phase:'running',environment_running:true,devices_ready:true,failure:null,
    });
    return route.fulfill({json:data});
  }
  if(path.includes('/remotes/')&&req.method()==='POST'){
    const {action,values}=req.postDataJSON();
    actions.push({action,values});
    return route.fulfill({json:action==='claim'?{lease:'fixture'}:{}});
  }
  if(req.method()!=='GET'){writes.push(path);return route.abort();}
  if(path.endsWith('/arm-positions'))return route.fulfill({json:joints});
  if(path.endsWith('/electromagnets'))return route.fulfill({json:{}});
  return route.continue();
});
const count=kind=>actions.filter(r=>r.action===kind).length;
try{
  await page.goto('http://127.0.0.1:15173/projects/heavy');
  await button('遥控器').waitFor();
  await page.getByLabel('层级面板').getByRole('button',{name:'heavy-1',exact:true}).waitFor();
  const tree=page.getByLabel('层级面板');
  await tree.getByRole('button',{name:'heavy-1',exact:true}).click();
  await expect(panel('属性')).toBeVisible();
  await expect(panel('属性').getByRole('button',{name:/^(设备连接|示教执行|遥控器|导航视图)$/})).toHaveCount(0);
  await shot('inspector');
  await page.getByRole('tab',{name:'设备连接',exact:true}).click();
  await expect(panel('设备连接')).toBeVisible();
  await expect(panel('设备连接').getByRole('button',{name:/打开遥控器|查看 .* 的属性|在场景中定位/})).toHaveCount(0);
  await shot('devices');
  await tree.getByRole('button',{name:'场地',exact:true}).click();
  await expect(panel('设备连接')).toBeVisible();
  for(const name of ['设备连接','遥控器']){
    await page.getByRole('tab',{name,exact:true}).click();
    const empty=panel(name);
    await expect(empty).toHaveText('选择对象');
    await expect(empty.getByRole('button')).toHaveCount(1);
  }
  await shot('empty-remote');
  await panel('遥控器').getByRole('button',{name:'遥控器对象 选择对象'}).click();
  await page.getByRole('menuitem',{name:/heavy-1/}).click();
  await expect(button('发送解锁手势')).toBeEnabled();
  await tree.getByRole('button',{name:'heavy-1',exact:true}).click({button:'right'});
  await expect(menu('属性')).toBeVisible();
  for (const name of ['对象功能','设备连接','遥控器','示教执行']) await expect(menu(name)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await button('视图').click();
  for (const name of ['设备连接','遥控器','示教执行']) await expect(menu(name)).toBeVisible();
  await menu('遥控器').click();
  await expect(panel('遥控器')).toBeVisible();
  await expect(button('接管输入')).toHaveCount(0);
  await expect(button('发送解锁手势')).toBeEnabled();
  assert.equal(actions.length,0);
  await open('遥控器');
  await expect(page.getByLabel('heavy-1 仿真操控',{exact:true})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('再次解锁',{exact:true})).toBeVisible();
  assert.equal(count('claim'),1);
  assert.ok(actions.some(r=>r.values?.[4]===-660));
  await page.keyboard.down('w');
  await expect.poll(()=>actions.at(-1)?.values?.[2]).toBe(660);
  await page.keyboard.up('w');
  await expect.poll(()=>actions.at(-1)?.values?.[2]).toBe(0);
  await open('示教执行');
  await expect(button('发送解锁手势')).toHaveCount(1);
  await expect(page.getByRole('dialog',{name:'真车示教执行'})).toHaveCount(0);
  await button('关节微调').click();
  const elbow=page.getByLabel('肘微调',{exact:true});
  await elbow.fill('25');
  const start=actions.length;
  await elbow.press('Enter');
  await expect(button('执行目标')).toBeEnabled();
  await page.waitForTimeout(550);
  assert.ok(actions.slice(start).every(r=>!r.values||(r.values[4]===0&&r.values[12]<12)));
  await shot('connected');
  await close('遥控器');
  await expect(panel('示教执行').getByText('再次解锁')).toBeVisible();
  assert.equal(count('claim'),1);
  assert.equal(count('release'),0);
  await close('示教执行');
  await expect.poll(()=>count('release')).toBe(1);
  await open('示教执行');
  await expect(button('发送解锁手势')).toBeEnabled();
  assert.equal(count('claim'),1);
  await button('发送解锁手势').click();
  await expect(page.getByText('再次解锁',{exact:true})).toBeVisible();
  assert.equal(count('claim'),2);
  await page.keyboard.press('Escape');
  await expect.poll(()=>count('release')).toBe(2);
  await page.reload();
  await expect(panel('示教执行')).toBeVisible();
  await expect(panel('遥控器')).not.toBeVisible();
  assert.equal(count('claim'),2);
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
  console.log('Passed: menu, one-step unlock, preview, shared lease, release, layout restore');
} catch(error){
  console.log({errors,writes,claims:count('claim'),releases:count('release')});
  await shot('connected-fail');
  throw error;
} finally {await browser.close();}
