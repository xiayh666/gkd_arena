import {firefox,expect} from '@playwright/test';import assert from 'node:assert/strict';import {writeFile} from 'node:fs/promises';
const browser=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});const report={passed:false,modules:[],errors:[]};
try{const page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(new URL('/projects',process.env.ARENA_URL || 'http://127.0.0.1:17910').href);await expect(page.getByRole('button',{name:'项目',exact:true})).toBeVisible();
for(const name of ['机器人','设备','项目']){
 const button=page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name,exact:true});
 await button.hover();await page.mouse.down();
 const ripple=await button.locator('.MuiTouchRipple-ripple').last().elementHandle();
 await page.mouse.up();
 await expect(button).toHaveAttribute('aria-current','page');
 assert(await ripple.evaluate(node=>node.isConnected),'ripple should remain attached after the route changes');
 const content=page.locator('[data-module-motion="entering"]');await expect(content).toHaveCount(1);
 const sample=await content.evaluate(el=>{
  const animation=el.getAnimations()[0];animation.pause();animation.currentTime=125;
  const paper=document.querySelector('.MuiDrawer-paper');
  const motionFrames=animation.effect.getKeyframes();
  const result={fromTransform:motionFrames[0].transform,toTransform:motionFrames.at(-1).transform,contentOpacity:Number(getComputedStyle(el).opacity),navigationOpacity:Number(getComputedStyle(paper).opacity),navigationOpacityAnimations:paper.getAnimations({subtree:true}).filter(a=>!a.effect.target.closest('.MuiTouchRipple-root')&&a.effect.getKeyframes().some(f=>'opacity' in f)).length,navigationLabels:[...paper.querySelectorAll('nav .MuiTypography-root')].map(label=>({opacity:Number(getComputedStyle(label).opacity),animation:getComputedStyle(label).animationName})),rootSnapshots:!!document.activeViewTransition};
  animation.finish();return result;
 });
 assert.equal(sample.fromTransform,'translateX(16px)');assert.equal(sample.toTransform,'translateX(0px)');assert(sample.contentOpacity>0&&sample.contentOpacity<1);assert.equal(sample.navigationOpacity,1);assert.equal(sample.navigationOpacityAnimations,0);assert(sample.navigationLabels.every(label=>label.opacity===1&&label.animation==='none')); assert.equal(sample.rootSnapshots,false);report.modules.push({name,...sample});
}
assert.deepEqual(report.errors,[]);report.passed=true;console.log(JSON.stringify(report));
}finally{await browser.close();await writeFile('/tmp/arena-module-motion-verification.json',JSON.stringify(report,null,2));}
