// Actual WebGL, isolated variant fixture; no writes to formal resources.
import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const endpoint='http://127.0.0.1:17900/api/v1/definitions/infantry%3A1.0.3/variants';
const base=(await (await fetch(endpoint)).json())[0];
const custom={...base,id:'motion-fixture',spec:{...base.spec,name:'动效专用 PROTO',colors:{...base.spec.colors,chassis:'#e13668'}}};
const report={passed:false,errors:[],browser:'firefox'};
const browser=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
try{
 const page=await browser.newPage({viewport:{width:1440,height:960}});page.setDefaultTimeout(120000);page.on('pageerror',e=>report.errors.push(e.message));
 await page.addInitScript(()=>localStorage.setItem('definitions/infantry%3A1.0.3/variants.selected','motion-fixture'));
 await page.route('**/api/v1/definitions/*/variants**',route=>{assert.equal(route.request().method(),'GET');return route.fulfill({json:[base,custom]});});
 await page.addInitScript(()=>new MutationObserver(()=>{
  const overlay=document.querySelector('[data-robot-motion]');
  if(overlay&&!overlay.dataset.checked){overlay.dataset.checked='true';(window.__motions||=[]).push({direction:overlay.dataset.robotMotionDirection,source:overlay.dataset.robotMotionSource,camera:document.querySelector('canvas[data-ready="true"]')?.dataset.cameraPosition,initialRect:Object.fromEntries(['left','top','width','height'].map(k=>[k,parseFloat(overlay.querySelector('canvas').style[k])]))});}
 }).observe(document,{childList:true,subtree:true}));
 await page.goto('http://127.0.0.1:15173/robots');
 const card=page.locator('[data-robot-surface="infantry:1.0.3"]').first();
 await expect(card).toHaveAttribute('data-robot-preview-model',custom.visual.url,{timeout:120000});
 const firstPoster=await card.locator('img').getAttribute('src');assert(firstPoster.startsWith('data:image/png'));
 await page.getByRole('button',{name:/infantry/}).click();await page.waitForURL('**/robots/infantry%3A1.0.3');
 await expect(page.locator('[data-robot-motion]')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'PROTO',exact:true})).toContainText('动效专用 PROTO');
 const canvas=page.getByLabel('机器人模型画布');await expect(canvas).toHaveAttribute('data-ready','true');
 const cameraFlight=await page.evaluate(()=>({from:JSON.parse(window.__motions[0].camera),to:JSON.parse(document.querySelector('canvas[data-ready="true"]').dataset.cameraPosition)}));
 assert(Math.hypot(...cameraFlight.from.map((v,i)=>v-cameraFlight.to[i]))>.1);
 // The dolly follows one viewing axis, without an added sideways orbit.
 const dx=cameraFlight.to[0]-cameraFlight.from[0],dy=cameraFlight.to[1]-cameraFlight.from[1];
 assert(dx>0&&dy<0,'entry must continue along the original camera axis');
 const beforeDrag=await canvas.evaluate(el=>el.toDataURL());
 await page.evaluate(()=>{window.__nativeRobotDrags=0;document.addEventListener('dragstart',()=>window.__nativeRobotDrags++);});
 // Change the viewpoint so returning cannot pass using the default poster.
 const bounds=await canvas.boundingBox();await page.mouse.move(bounds.x+bounds.width*.5,bounds.y+bounds.height*.5);await page.mouse.down();await page.mouse.move(bounds.x+bounds.width*.65,bounds.y+bounds.height*.54,{steps:12});await page.mouse.up();await page.waitForTimeout(500);
 assert.notEqual(await canvas.evaluate(el=>el.toDataURL()),beforeDrag);assert.equal(await page.evaluate(()=>window.__nativeRobotDrags),0);
 await page.getByRole('button',{name:'返回机器人',exact:true}).click();await page.waitForURL('**/robots');
 const overlay=page.locator('[data-robot-motion]');await expect(overlay).toHaveCount(1);
 // Both layout and camera consume the same Material progress, including at a pause.
 await overlay.evaluate(el=>{for(const animation of el.getAnimations({subtree:true})){animation.pause();animation.currentTime=250;}});
 await page.waitForTimeout(100);
 const midpoint=await overlay.evaluate(el=>({rect:Object.fromEntries(['left','top','width','height'].map(k=>[k,parseFloat(el.querySelector('canvas').style[k])])),animations:el.getAnimations({subtree:true}).length}));assert.equal(midpoint.animations,1);
 const captionOpacity=await overlay.locator('[data-robot-motion-caption="incoming"]').evaluate(el=>Number(getComputedStyle(el).opacity));assert(captionOpacity>0&&captionOpacity<1);
 const synchronization=await overlay.evaluate(el=>{const animation=el.getAnimations()[0];return {camera:Number(document.querySelector('canvas[data-ready="true"]').dataset.viewResetProgress),layout:animation.effect.getComputedTiming().progress,easing:animation.effect.getTiming().easing,duration:animation.effect.getTiming().duration};});
 assert.equal(synchronization.easing,'cubic-bezier(0.2, 0, 0, 1)');assert.equal(synchronization.duration,500);assert(Math.abs(synchronization.camera-synchronization.layout)<.0001);assert(synchronization.camera>0&&synchronization.camera<1);
 // Pause at the exact endpoint and compare its crop with the destination image.
 await overlay.evaluate(el=>{for(const animation of el.getAnimations({subtree:true})){animation.pause();animation.currentTime=500;}});
 await page.waitForTimeout(100);
 const alignment=await overlay.evaluate(el=>{
  for(const animation of el.getAnimations({subtree:true})){animation.pause();animation.currentTime=500;}
  const target=document.querySelector('[data-robot-surface="infantry:1.0.3"]');
  const image=el.querySelector('canvas'),b=target.getBoundingClientRect();
  return {image:image.toDataURL('image/png'),target:target.querySelector('img').src,endpoint:{left:image.style.left,top:image.style.top,width:image.style.width,height:image.style.height},rect:{x:b.x,y:b.y,width:b.width,height:b.height}};
 });
 const startRect=await page.evaluate(()=>window.__motions.find(m=>m.direction==='close').initialRect);
 for(const key of ['left','top','width','height'])assert(Math.abs(midpoint.rect[key]-(startRect[key]+(parseFloat(alignment.endpoint[key])-startRect[key])*synchronization.layout))<.1);
 assert(alignment.target.startsWith('data:image/png'));assert.equal(alignment.target,firstPoster);
 // Pixel equality between crop of the animated full frame and cached card image.
 const pixels=await page.evaluate(async({image,target,endpoint,rect})=>{
  const full=new Image();full.src=image;const thumb=new Image();thumb.src=target;await Promise.all([full.decode(),thumb.decode()]);
  const out=document.createElement('canvas');out.width=800;out.height=800;const ctx=out.getContext('2d');ctx.drawImage(thumb,0,0);const expected=ctx.getImageData(0,0,800,800).data;
  const left=parseFloat(endpoint.left)-rect.x,top=parseFloat(endpoint.top)-rect.y,w=parseFloat(endpoint.width),h=parseFloat(endpoint.height);
  const size=Math.min(rect.width,rect.height),x=(rect.width-size)/2,y=(rect.height-size)/2;
  ctx.fillStyle='#fffbff';ctx.fillRect(0,0,800,800);ctx.drawImage(full,(x-left)/w*full.width,(y-top)/h*full.height,size/w*full.width,size/h*full.height,0,0,800,800);
  const actual=ctx.getImageData(0,0,800,800).data;let difference=0;for(let i=0;i<actual.length;i++)difference+=Math.abs(actual[i]-expected[i]);
  return {width:full.width,height:full.height,thumbnailWidth:thumb.width,meanPixelDifference:difference/actual.length};
 },alignment);assert.equal(pixels.thumbnailWidth,800);assert(pixels.meanPixelDifference<.1,JSON.stringify(pixels));
 await overlay.evaluate(el=>{for(const animation of el.getAnimations({subtree:true}))animation.finish();});
 await expect(overlay).toHaveCount(0);await expect(card.locator('img')).toHaveAttribute('src',alignment.target);
 await page.screenshot({path:'/tmp/arena-proto-matched-return.png'});
 const forcedDragBlocked=await card.locator('img').evaluate(img=>{
  // Capture guard must block even an image that becomes draggable later.
  img.draggable=true;
  const event=new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:new DataTransfer()});
  const accepted=img.dispatchEvent(event);img.draggable=false;
  return !accepted&&event.defaultPrevented;
 });assert(forcedDragBlocked);
 await page.getByRole('button',{name:/infantry/}).click();await page.waitForURL('**/robots/infantry%3A1.0.3');await expect(page.locator('[data-robot-motion]')).toHaveCount(0);await expect(page.getByRole('button',{name:'PROTO',exact:true})).toContainText('动效专用 PROTO');
 const motions=await page.evaluate(()=>window.__motions);assert.deepEqual(motions.map(m=>m.direction),['open','close','open']);assert(motions.every(m=>m.source==='prepared-render'));assert.deepEqual(report.errors,[]);
 Object.assign(report,{passed:true,selectedProto:true,dynamicCardPreview:true,returnResetsDefaultView:true,motions,pixels,synchronization,cameraFlight,leftDragRotates:true,nativeImageDrags:0,captionAppearsDuringMotion:true,singleGeometryTimeline:true,forcedNativeDragBlocked:true});
 console.log(JSON.stringify(report));
}finally{await browser.close();await writeFile('/tmp/arena-proto-motion-verification.json',JSON.stringify(report,null,2));}
