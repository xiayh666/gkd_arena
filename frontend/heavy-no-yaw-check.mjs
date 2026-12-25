import {firefox,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const base=process.env.ARENA_URL||'http://127.0.0.1:15173';
const browser=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
const report={passed:false,errors:[]};
try {
 const page=await browser.newPage({viewport:{width:1600,height:1000}});
 page.setDefaultTimeout(120000);
 page.on('pageerror',e=>report.errors.push(e.message));
 await page.goto(base+'/robots/heavy%3A1.0.4');
 await expect(page.getByLabel('机器人模型画布')).toHaveAttribute('data-ready','true');
 await expect(page.getByRole('treeitem',{name:'电机 gimbal_yaw_motor',exact:true})).toHaveCount(0);
 for(const part of ['pitch']) {
  await page.getByRole('treeitem',{name:'电机 gimbal_'+part+'_motor',exact:true}).click();
  await expect(page.getByRole('checkbox',{name:part+'_visual',exact:true})).toBeChecked();
  await page.screenshot({path:'/tmp/heavy-no-yaw-'+part+'.png'});
 }
 assert.deepEqual(report.errors,[]);
 Object.assign(report,{passed:true,version:'1.0.4',pitchMeshBinding:true,yawAbsent:true});
 await page.goto(base+'/projects/heavy');
 await expect(page.getByLabel('三维场景画布',{exact:true})).toHaveAttribute('data-ready','true');
 await expect(page.getByRole('button',{name:'云台左转',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'云台右转',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'抬头',exact:true})).toBeVisible();
 console.log(JSON.stringify(report));
} finally {
 await browser.close();
 await writeFile('/tmp/heavy-no-yaw-browser-report.json',JSON.stringify(report,null,2)+'\n');
}
