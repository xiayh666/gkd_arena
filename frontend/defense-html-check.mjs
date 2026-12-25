import {firefox,expect} from '@playwright/test';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const file=pathToFileURL(resolve('doc/defense/GKD Arena答辩演示.html')).href;
const report={passed:false,errors:[],externalRequests:[],slides:[],checks:{}};
const screenshotDir='/tmp/opencode/arena-defense';
await mkdir(screenshotDir,{recursive:true});
const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000}});page.on('pageerror',e=>report.errors.push(String(e)));page.on('request',r=>{if(/^https?:/.test(r.url()))report.externalRequests.push(r.url());});
 await page.goto(file);await page.waitForTimeout(700);
 const {slideCount,mainSlides}=await page.evaluate(()=>window.deckInfo);
  assert.equal(slideCount,6);assert.equal(mainSlides,6);
 assert.equal(slideCount,await page.locator('.slide').count());
  assert.deepEqual(await page.locator('.slide').evaluateAll(slides=>slides.map(s=>s.dataset.title)),['GKD Arena','功能演示','设计总览','表分析','实体关系图','E-R 图']);
 report.slideCount=slideCount;report.mainSlides=mainSlides;
  for(let i=0;i<slideCount;i++){
   if(i)await page.keyboard.press('ArrowRight');await page.waitForTimeout(700);
   const state=await page.evaluate(()=>{const s=document.querySelector('.slide.active'),stage=document.getElementById('stage'),r=stage.getBoundingClientRect(),limit=s.querySelector('.slide-foot')?.getBoundingClientRect().top??r.bottom;const bad=Array.from(s.querySelectorAll('h1,h2,h3,p,li,td,th,figure,.diagram img,.callout,.db-panel,.db-table')).filter(el=>{if(el.closest('.er-surface')||el.closest('.architecture-diagram')&&el.tagName==='IMG')return false;const b=el.getBoundingClientRect();return b.bottom>limit-4||b.left<r.left-1||b.right>r.right+1||el.scrollWidth>el.clientWidth+3&&el.clientWidth>0;}).map(el=>({tag:el.tagName,cls:el.className,text:el.textContent.slice(0,55)}));return {title:s.dataset.title,bad,stage:{x:r.x,y:r.y,right:r.right,bottom:r.bottom},brokenImages:Array.from(s.querySelectorAll('img')).filter(im=>!im.complete||!im.naturalWidth).length};});
  report.slides.push(state);await page.screenshot({path:`${screenshotDir}/slide-${String(i+1).padStart(2,'0')}.png`});
  if(i===1){
   const s=page.locator('.slide.active');assert.equal((await s.textContent()).trim(),'功能演示');
   const [outer,inner]=await Promise.all([s.boundingBox(),s.locator('h2').boundingBox()]);
   assert(Math.abs(outer.x+outer.width/2-inner.x-inner.width/2)<1);
   assert(Math.abs(outer.y+outer.height/2-inner.y-inner.height/2)<1);report.checks.centeredDemo=true;
  }
 }
 await page.keyboard.press('Home');await page.keyboard.press('n');await expect(page.getByRole('complementary',{name:'讲稿备注'})).toBeVisible();await expect(page.locator('#note-title')).toHaveText('GKD Arena');await page.keyboard.press('ArrowRight');await expect(page.locator('#note-title')).toHaveText('功能演示');await page.keyboard.press('n');report.checks.notes=true;
  await page.keyboard.press('o');await expect(page.getByRole('dialog',{name:'幻灯片目录'})).toBeVisible();await page.getByRole('button',{name:/06.*E-R 图/}).click();await expect(page.locator('.slide.active')).toHaveAttribute('data-title','E-R 图');report.checks.overview=true;
  await page.locator('[data-action="er-lightbox"]').focus();await page.keyboard.press('Space');
  const erDialog=page.getByRole('dialog',{name:'放大 E-R 图'});await expect(erDialog).toBeVisible();await expect(erDialog.locator('img')).toBeInViewport();await page.keyboard.press('Escape');await expect(erDialog).not.toBeVisible();report.checks.imageZoom=true;
  const erCanvas=page.locator('.er-canvas');await erCanvas.focus();const before=await erCanvas.locator('xpath=..').evaluate(el=>el.querySelector('.er-surface').style.transform);await erCanvas.locator('xpath=..').locator('[data-er-action="zoom-in"]').click();const after=await erCanvas.locator('xpath=..').evaluate(el=>el.querySelector('.er-surface').style.transform);assert.notEqual(before,after);report.checks.erControls=true;
  await page.reload();await expect(page.locator('.slide.active')).toHaveAttribute('data-title','E-R 图');report.checks.hashReload=true;
  await page.keyboard.press('Home');await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowLeft');await page.waitForTimeout(750);assert.equal(await page.locator('.slide.active h1').evaluate(el=>getComputedStyle(el).opacity),'1');report.checks.animationReplay=true;
  await page.keyboard.press('Home');await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');await expect(page.locator('.architecture-canvas')).toBeVisible();const architectureCanvas=page.locator('.architecture-canvas');const architectureBefore=await architectureCanvas.locator('xpath=..').evaluate(el=>el.querySelector('.architecture-surface').style.transform);await architectureCanvas.locator('xpath=..').locator('[data-architecture-action="zoom-in"]').click();const architectureZoomed=await architectureCanvas.locator('xpath=..').evaluate(el=>el.querySelector('.architecture-surface').style.transform);assert.notEqual(architectureBefore,architectureZoomed);const architectureBox=await architectureCanvas.boundingBox();await page.mouse.move(architectureBox.x+architectureBox.width/2,architectureBox.y+architectureBox.height/2);await page.mouse.down();await page.mouse.move(architectureBox.x+architectureBox.width/2+40,architectureBox.y+architectureBox.height/2+20);await page.mouse.up();const architectureDragged=await architectureCanvas.locator('xpath=..').evaluate(el=>el.querySelector('.architecture-surface').style.transform);assert.notEqual(architectureZoomed,architectureDragged);report.checks.architectureControls=true;
 for(const size of [{width:1366,height:768},{width:1024,height:768},{width:800,height:600}]){await page.setViewportSize(size);await page.waitForTimeout(100);const bounds=await page.locator('#stage').boundingBox();assert(bounds.x>=-1&&bounds.y>=-1&&bounds.x+bounds.width<=size.width+1&&bounds.y+bounds.height<=size.height-60+1,JSON.stringify({size,bounds}));}report.checks.viewportScaling=true;
 await page.emulateMedia({reducedMotion:'reduce'});await page.keyboard.press('ArrowRight');await page.waitForTimeout(100);assert.equal(await page.locator('.slide.active h2').evaluate(el=>getComputedStyle(el).animationName),'none');report.checks.reducedMotion=true;
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.externalRequests,[]);assert(report.slides.every(s=>s.brokenImages===0));assert(report.slides.every(s=>s.bad.length===0),JSON.stringify(report.slides.filter(s=>s.bad.length)));report.passed=true;
}finally{await writeFile('doc/defense/verification.json',JSON.stringify(report,null,2));await browser.close();}
