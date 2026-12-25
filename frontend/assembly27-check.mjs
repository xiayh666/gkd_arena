// Real model and scene draft acceptance. No saved scenes or running simulations are changed.
import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const backend=process.env.ARENA_TEST_URL||'http://127.0.0.1:17900';
const frontend=process.env.ARENA_WEB_URL||'http://127.0.0.1:15173';
const get=async path=>{const r=await fetch(backend+'/api/v1/'+path);assert(r.ok,`${path}: ${r.status}`);return r.json();};
const report={passed:false,errors:[]};
const catalog=await get('catalog');
assert(catalog.robots.some(r=>r.definition_id==='infantry'));
const robot=catalog.robots.find(r=>r.definition_id==='heavy'&&r.version==='1.0.2');
assert(robot);assert(robot.remotes.some(r=>r.name==='operator'));assert(robot.programs.some(p=>p.id==='heavyctrl'));assert.equal(robot.visual.triangles,5299668);assert.equal(robot.motors.length,14);
const armJoints=['left','right'].flatMap(side=>['base','shoulder','elbow','wrist'].map(joint=>`arm_${side}_${joint}`));
for(const joint of armJoints){const motor=robot.motors.find(m=>m.joint===joint);assert(motor,`missing arm motor ${joint}`);assert.equal(motor.bus,'can1');assert.equal(motor.id,armJoints.indexOf(joint)+1);assert.equal(motor.model,joint.endsWith('shoulder')?'DM_J8009P':joint.endsWith('wrist')?'DM_J4340':'DM_J4310');}
assert.deepEqual(robot.joints,['wheel_fl','wheel_fr','wheel_bl','wheel_br',...armJoints,'gimbal_yaw','gimbal_pitch']);
const variants=await get('definitions/'+encodeURIComponent('heavy:1.0.2')+'/variants');
const base=variants.find(v=>v.id==='default');assert(base);
for(const joint of armJoints){assert.deepEqual(base.spec.parts['motor:'+joint+'_motor'],[joint+'_visual']);}
for(const node of [...armJoints,'pitch'])assert(robot.visual.nodes.includes(node),`missing visual part ${node}`);
const workspace=await get('project');
const template=workspace.templates.find(t=>t.definition_id==='heavy'&&t.version==='1.0.2'&&t.is_current);
assert(template,'重装必须可以添加到场景');
const original=await get('project/scenes/ordinary');
const document=structuredClone(original.document);
document.robots.push({id:'assembly27-validation',template:template.key,model_revision:template.model_revision,translation_m:[1,1,.02],yaw_rad:0,programs:null});
const validation=await fetch(backend+'/api/v1/project/scenes/ordinary/validate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(document)});
assert(validation.ok,await validation.text());
const browser=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
try {
 const page=await browser.newPage({viewport:{width:1440,height:960}});page.setDefaultTimeout(120000);
 page.on('pageerror',e=>report.errors.push(e.message));
 await page.goto(frontend+'/robots');
 await expect(page.getByRole('button',{name:/infantry/}).first()).toBeVisible();
 await page.getByRole('button',{name:/heavy.*1\.0\.2/}).click();
 await page.waitForURL('**/robots/heavy%3A1.0.2');
 const canvas=page.getByLabel('机器人模型画布');await expect(canvas).toHaveAttribute('data-ready','true');
 for(const side of ['左臂','右臂'])for(const [title,model] of [['基座','4310'],['肩部','8009P'],['肘部','4310'],['腕部','4340']]){
  const item=page.getByRole('treeitem',{name:`电机 ${side}·${title} ${model}`,exact:true});
  await expect(item).toBeVisible();
  await item.click();
  const joint=`arm_${side==='左臂'?'left':'right'}_${({基座:'base',肩部:'shoulder',肘部:'elbow',腕部:'wrist'})[title]}`;
  await expect(page.getByRole('checkbox',{name:joint+'_visual',exact:true})).toBeChecked();
 }
 await page.getByRole('treeitem',{name:'电机 左臂·腕部 4340',exact:true}).click();
 await expect(page.getByRole('checkbox',{name:'arm_left_wrist_visual',exact:true})).toBeChecked();
 await page.waitForTimeout(1200);
 await page.screenshot({path:'/tmp/arena-assembly27-visible.png'});
 assert.equal(await canvas.evaluate(c=>c.width>0&&c.height>0),true);
 assert.deepEqual(report.errors,[]);
 Object.assign(report,{passed:true,triangles:robot.visual.triangles,motors:robot.motors.length,armMotors:armJoints.length,armMeshBindingsVerified:true,sceneTemplate:template.key,sceneDraftValidated:true,webglReady:true,screenshot:'/tmp/arena-assembly27-visible.png',physicsAccepted:false});
 console.log(JSON.stringify(report));
} finally {await browser.close();await writeFile('/tmp/arena-assembly27-verification.json',JSON.stringify(report,null,2)+'\n');}
