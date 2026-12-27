import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const browser=await chromium.launch({headless:true,args:['--enable-unsafe-swiftshader']});
const report={passed:false,errors:[]};
try{
 const page=await browser.newPage({viewport:{width:1000,height:800}});page.on('pageerror',e=>report.errors.push(e.message));
 await page.goto('http://127.0.0.1:15173');
 await page.evaluate(async()=>{
  const {SceneView}=await import('/src/scene/scene-view.ts');
  const {openModels}=await import('/tests/fixtures/sceneView.ts');
  window.models=await openModels();
  document.body.innerHTML='<div id="test" style="position:fixed;inset:0"></div>';
  window.testCommits=[];window.testView=new SceneView(document.querySelector('#test'),()=>{},(id,pose)=>window.testCommits.push({id,pose}),{background:'#fff',primary:'#7654ae',text:'#222'},window.models.consume);
  window.testView.sync([], 'box',false,{},[{id:'box',translation_m:[0,0,.5],yaw_rad:0,color:'#222222',fixed:true,mass_kg:1,geometry:{kind:'box',size_m:[1,1,1]}}]);
  window.testView.setWorld(null);window.testView.focus(true);
 });
 const state=()=>page.evaluate(()=>{
  const {camera,orbit}=window.testView;
  return {camera:camera.position.toArray(),quaternion:camera.quaternion.toArray(),target:orbit.target.toArray(),
   distance:orbit.getDistance(),zoom:camera.zoom,commits:window.testCommits};
 });
 async function drag(button,shift=false){if(shift)await page.keyboard.down('Shift');await page.mouse.move(shift?500:200,shift?400:200);await page.mouse.down({button});await page.mouse.move(shift?550:250,shift?430:230,{steps:10});await page.mouse.up({button});if(shift)await page.keyboard.up('Shift');}
 let before=await state();await drag('left');let after=await state();assert.notDeepEqual(after.quaternion,before.quaternion);assert.equal(after.commits.length,0);report.leftOrbit=true;
 before=after;await drag('right');after=await state();assert.notDeepEqual(after.camera,before.camera);assert.equal(after.commits.length,0);report.rightPan=true;
 before=after;await drag('middle');after=await state();assert.notDeepEqual(after.camera,before.camera);report.middleZoom=true;
 // Replay two poses locally to exercise follow without launching a worker.
 before=after;
 await page.evaluate(()=>{
  const view=window.testView;
  window.restoreCamera=view.preserveEditorCamera();
  view.follow('box');
  for(const x of [0,8])view.displayFrame({ms:x,paused:false,contacts:0,poses:[{id:'box',base:[x,0,.5,1,0,0,0]}]});
 });
 assert.notDeepEqual((await state()).target,before.target);
 await drag('left');await drag('right');await drag('middle');
 assert.notDeepEqual((await state()).quaternion,before.quaternion);
 await page.evaluate(async()=>{
  window.testView.displayFrame();
  window.restoreCamera();
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
 });
 assert.deepEqual(await state(),before);report.cameraRestoredAfterFollowAndGestures=true;
 await page.evaluate(()=>window.testView.focus(true));await drag('left',true);after=await state();assert(after.commits.length>0);report.shiftTranslation=true;
 await drag('right',true);after=await state();assert(Math.abs(after.commits.at(-1).pose.yaw_rad)>1e-8);report.shiftRotation=true;
 before=after;await page.keyboard.down('Shift');await page.mouse.wheel(0,-100);await page.keyboard.up('Shift');await page.waitForTimeout(100);after=await state();assert(after.commits.at(-1).pose.translation_m[2]>before.commits.at(-1).pose.translation_m[2]);report.shiftWheelLift=true;
 await page.evaluate(()=>window.testView.sync([], 'box',true,{},[{id:'box',translation_m:[0,0,.5],yaw_rad:0,color:'#222222',fixed:true,mass_kg:1,geometry:{kind:'box',size_m:[1,1,1]}}]));
 before=await state();await drag('left',true);after=await state();assert.equal(after.commits.length,before.commits.length);report.runningEditDisabled=true;
 const start=await page.evaluate(async()=>{
  const view=window.testView;
  view.sync([], 'box',false,{},[{id:'box',translation_m:[0,0,.5],yaw_rad:0,color:'#222222',mass_kg:1,
   geometry:{kind:'box',size_m:[1,1,1]},scale:[1,1.25,2]}]);
  view.mode('scale',true);view.focus(true);view.top();
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const canvas=view.renderer.domElement.getBoundingClientRect();
  const cx=canvas.left+canvas.width/2,cy=canvas.top+canvas.height/2;
  // Locate the actual X handle before dragging so the probe also exercises picking.
  for(let offset=canvas.height*.18;offset>10;offset-=2){
   view.transform.pointerHover({x:offset*2/canvas.width,y:0,button:0});
   if(view.transform.axis==='X')return {x:cx+offset,y:cy};
  }
  throw Error('X scale handle not reachable');
 });
 const dragHandle=async()=>{
  await page.mouse.move(start.x,start.y);
  await page.mouse.down();
  await page.mouse.move(start.x+61,start.y,{steps:10});
  const scale=await page.evaluate(()=>window.testView.transform.object.scale.toArray());
  assert(scale[0]>1);assert(Math.abs(scale[0]*10-Math.round(scale[0]*10))<1e-6);
  assert.deepEqual(scale.slice(1),[1.25,2]);
  assert.equal((await state()).commits.length,before.commits.length);
  return scale;
 };
 await dragHandle();
 await page.evaluate(()=>window.testView.cancelDrag());
 await page.mouse.move(start.x+90,start.y);await page.mouse.up();
 assert.deepEqual(await page.evaluate(()=>window.testView.transform.object.scale.toArray()),[1,1.25,2]);
 const scale=await dragHandle();await page.mouse.up();
 after=await state();assert.equal(after.commits.length,before.commits.length+1);
 assert.deepEqual(after.commits.at(-1),{id:'box',pose:{scale}});report.localScaleSnapCancelAndCommit=true;
 await page.evaluate(()=>{window.testView.dispose();return window.models.close();});
 assert.deepEqual(report.errors,[]);report.passed=true;console.log(JSON.stringify(report));
}finally{await browser.close();await writeFile('/tmp/arena-webots-controls-verification.json',JSON.stringify(report,null,2));}
