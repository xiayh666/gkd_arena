import {firefox,expect} from '@playwright/test';
import {writeFile,mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
const origin='http://127.0.0.1:15173';
const root='/tmp/arena-sentry-browser';await mkdir(root,{recursive:true});
const browser=await firefox.launch({headless:true});const errors=[];
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'});page.on('pageerror',error=>errors.push(error.message));
 await page.goto(origin+'/robots/infantry%3A1.0.3');
 await page.getByRole('button',{name:'PROTO',exact:true}).click();await page.getByRole('button',{name:'sentry',exact:true}).click();await page.keyboard.press('Escape');
 await page.getByRole('treeitem',{name:'激光雷达 MID-360',exact:true}).click();
 await expect(page.getByRole('switch',{name:'启用仿真采集'})).toBeChecked();await expect(page.getByRole('switch',{name:'显示雷达外壳'})).toBeChecked();
 await expect(page.getByRole('spinbutton',{name:'Z（m）'})).toHaveValue('0.37');await expect(page.getByRole('spinbutton',{name:'角度（rad）'})).toHaveValue(String(Math.PI));
 await page.waitForTimeout(1000);await page.screenshot({path:root+'/sentry.png'});
 await page.getByRole('tab',{name:'程序',exact:true}).click();await page.getByRole('treeitem',{name:'程序 navigation',exact:true}).click();
 await expect(page.getByRole('treeitem',{name:'程序 lidar-bridge',exact:true})).toBeVisible();await page.screenshot({path:root+'/navigation.png'});
 await page.getByRole('button',{name:'PROTO',exact:true}).click();await page.getByRole('button',{name:'默认配置',exact:true}).click();await page.keyboard.press('Escape');
 await expect(page.getByRole('treeitem',{name:'程序 navigation',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'PROTO',exact:true}).click();await page.getByRole('button',{name:'sentry',exact:true}).click();await page.keyboard.press('Escape');
 await expect(page.getByRole('treeitem',{name:'程序 navigation',exact:true})).toBeVisible();
 assert.deepEqual(errors,[]);await writeFile(root+'/report.json',JSON.stringify({passed:true,invertedMount:true,housingVisible:true,protoScopedProgramPage:true,errors},null,2));
}finally{await browser.close();}
