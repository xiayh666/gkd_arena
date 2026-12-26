import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const base='http://127.0.0.1:15173',api='http://127.0.0.1:17900/api/v1/';
const versions=(await(await fetch(api+'directory')).json()).robot_versions.filter(r=>r.robot==='heavy');
assert.equal(versions.length,1);assert.equal(versions[0].version,'1.0.7');
const browser=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
const report={passed:false,errors:[]};
try{
 const page=await browser.newPage({viewport:{width:1500,height:1000}});page.setDefaultTimeout(120000);page.on('pageerror',e=>report.errors.push(e.message));
 await page.goto(base+'/robots/'+encodeURIComponent('heavy:1.0.7'));
 await expect(page.getByLabel('机器人模型画布')).toHaveAttribute('data-ready','true');
 for(const side of ['左','右']){
  await page.getByRole('treeitem',{name:`电机 ${side}臂·腕部 4310`,exact:true}).click();
  const boxes=page.getByRole('checkbox',{name:new RegExp(`arm_${side==='左'?'left':'right'}_wrist_instance_`)});
  assert((await boxes.count())>=3);
  for(const box of await boxes.all())await expect(box).toBeChecked();
 }
 await page.goto(base+'/projects/heavy');
 const canvas=page.getByLabel('三维场景画布',{exact:true});await expect(canvas).toHaveAttribute('data-ready','true');
 await expect(canvas).toHaveAttribute('data-model-source','/assets/robots/heavy-1.0.7.glb');
 await page.waitForTimeout(800);const count=Number(await canvas.getAttribute('data-render-count'));await page.waitForTimeout(800);const idle=Number(await canvas.getAttribute('data-render-count'))-count;assert(idle<8,`idle redraws ${idle}`);
 await canvas.hover();await page.mouse.wheel(0,160);await expect.poll(async()=>Number(await canvas.getAttribute('data-render-count'))).toBeGreaterThan(count);
 await page.screenshot({path:'/tmp/heavy-detachable-current.png'});
 await page.getByRole('button',{name:'项目菜单',exact:true}).click();
 await page.getByRole('menuitem',{name:'遥控器',exact:true}).click();
 await expect(page.getByRole('button',{name:'左电磁铁',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'右电磁铁',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'项目菜单',exact:true}).click();
 await page.getByRole('menuitem',{name:'末端示教',exact:true}).click();
 await page.getByRole('button',{name:'关节微调'}).click();
 await expect(page.getByLabel('腕微调',{exact:true})).toBeVisible();
 assert.deepEqual(report.errors,[]);Object.assign(report,{passed:true,version:'1.0.7',wristBindings:true,magnetButtons:true,noIdleContinuousRedraw:true,idleFrames:idle});
 console.log(JSON.stringify(report));
}finally{await browser.close();await writeFile('/tmp/heavy-detachable-current-browser-report.json',JSON.stringify(report,null,2)+'\n')}
