import {firefox,expect} from '@playwright/test';
import fs from 'node:fs/promises';
const browser=await firefox.launch({headless:true});const report={passed:false,errors:[]};
try{
 const page=await browser.newPage({viewport:{width:1400,height:1100}});
 page.on('pageerror',error=>report.errors.push(error.message));
 await page.goto('http://127.0.0.1:15173/experiments/sac-posttraining/index.html');
 await expect(page.getByRole('heading',{name:'SAC 后训练评测'})).toBeVisible();
 const baseline=await page.request.get('http://127.0.0.1:15173/experiments/sac-posttraining/baseline.json').then(r=>r.json());
 await expect(page.locator('#cases option')).toHaveCount(baseline.episodes);
 await page.locator('#suite').selectOption('development');
 await expect(page.locator('#cases option')).toHaveCount(18);
 await page.locator('#cases').selectOption('10');
 await expect(page.locator('#detail')).toContainText('候选：碰撞');
 report.developmentFailureVisible=true;
 await page.locator('#suite').selectOption('independent');
 await expect(page.locator('#cases option')).toHaveCount(60);
 await page.locator('#cases').selectOption('30');
 await expect(page.locator('#detail')).toContainText('原模型');
 await page.getByRole('button',{name:'播放',exact:true}).click();
 await page.waitForTimeout(300);
 const progress=await page.locator('#time').inputValue();
 if(Number(progress)<=0||Number(progress)>=1000)throw Error('Playback did not advance');
 await page.getByRole('button',{name:'播放',exact:true}).click();
 report.status=await page.locator('#status').textContent();
 report.tableRows=await page.locator('#results tr').count();
 report.playbackProgress=Number(progress);
 report.passed=report.errors.length===0;
 await page.screenshot({path:'../doc/navigation-sac-posttraining/evaluation-page.png'});
 console.log(JSON.stringify(report));
}finally{
 await browser.close();await fs.writeFile('../doc/navigation-sac-posttraining/browser-verification.json',JSON.stringify(report,null,2));
}
