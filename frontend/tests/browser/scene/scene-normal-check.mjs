// Isolated browser fixture: scene material policy, no management API writes.
import {firefox} from '@playwright/test';
import fs from 'node:fs/promises';
const manifest=JSON.parse(await fs.readFile('../assets/robots/infantry/model/Infantry.editor.json','utf8'));
const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1000,height:760}});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/__scene_normal_check',route=>route.fulfill({contentType:'text/html',body:'<html><body style="margin:0"><div id="host" style="width:1000px;height:760px"></div></body></html>'}));
 await page.goto('http://127.0.0.1:15173/__scene_normal_check');
 await page.evaluate(async visual=>{
  const {SceneView}=await import('/src/scene/scene-view.ts');
  const {openModels}=await import('/tests/fixtures/sceneView.ts');
  window.models=await openModels();
  const view=new SceneView(document.querySelector('#host'),()=>{},()=>{},{background:'#f8f9fb',primary:'#6750a4',text:'#17191d',preview:true},window.models.consume);
  window.normalCheckView=view;
  view.sync([{id:'a',template:'robot',translation_m:[0,0,0],yaw_rad:0}],null,false,{robot:visual});
 },manifest.visual);
 await page.waitForFunction(()=>document.querySelector('canvas')?.dataset.loadedModels==='1',null,{timeout:60000});
 const report=await page.evaluate(()=>{
  const view=window.normalCheckView;view.focus(true);let meshes=0,flat=0;
  view.scene.traverse(o=>{if(o.userData.sharedGeometry){meshes++;if((Array.isArray(o.material)?o.material:[o.material]).every(m=>m.flatShading))flat++;}});
  return {meshes,flat};
 });
 if(report.meshes!==77||report.flat!==77||errors.length)throw Error(JSON.stringify({report,errors}));
 await page.screenshot({path:'/tmp/arena-scene-normal-fixed.png'});
 console.log(JSON.stringify({...report,errors,screenshot:'/tmp/arena-scene-normal-fixed.png'}));
 await page.evaluate(()=>{window.normalCheckView.dispose();return window.models.close();});
}finally{await browser.close();}
