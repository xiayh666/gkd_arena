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
 const state=()=>page.evaluate(()=>({camera:window.testView.camera.position.toArray(),quaternion:window.testView.camera.quaternion.toArray(),commits:window.testCommits}));
 async function drag(button,shift=false){if(shift)await page.keyboard.down('Shift');await page.mouse.move(shift?500:200,shift?400:200);await page.mouse.down({button});await page.mouse.move(shift?550:250,shift?430:230,{steps:10});await page.mouse.up({button});if(shift)await page.keyboard.up('Shift');}
 let before=await state();await drag('left');let after=await state();assert.notDeepEqual(after.quaternion,before.quaternion);assert.equal(after.commits.length,0);report.leftOrbit=true;
 before=after;await drag('right');after=await state();assert.notDeepEqual(after.camera,before.camera);assert.equal(after.commits.length,0);report.rightPan=true;
 before=after;await drag('middle');after=await state();assert.notDeepEqual(after.camera,before.camera);report.middleZoom=true;
 await page.evaluate(()=>window.testView.focus(true));await drag('left',true);after=await state();assert(after.commits.length>0);report.shiftTranslation=true;
 await drag('right',true);after=await state();assert.notEqual(after.commits.at(-1).pose.yaw_rad,0);report.shiftRotation=true;
 before=after;await page.keyboard.down('Shift');await page.mouse.wheel(0,-100);await page.keyboard.up('Shift');await page.waitForTimeout(100);after=await state();assert(after.commits.at(-1).pose.translation_m[2]>before.commits.at(-1).pose.translation_m[2]);report.shiftWheelLift=true;
 await page.evaluate(()=>window.testView.sync([], 'box',true,{},[{id:'box',translation_m:[0,0,.5],yaw_rad:0,color:'#222222',fixed:true,mass_kg:1,geometry:{kind:'box',size_m:[1,1,1]}}]));
 before=await state();await drag('left',true);after=await state();assert.equal(after.commits.length,before.commits.length);report.runningEditDisabled=true;
 await page.evaluate(()=>{window.testView.dispose();return window.models.close();});
 assert.deepEqual(report.errors,[]);report.passed=true;console.log(JSON.stringify(report));
}finally{await browser.close();await writeFile('/tmp/arena-webots-controls-verification.json',JSON.stringify(report,null,2));}
