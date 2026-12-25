import {firefox, expect} from '@playwright/test';
import fs from 'node:fs/promises';
const base = 'http://127.0.0.1:15173/experiments/sac-passages/';
const browser = await firefox.launch({headless: true});
const report = {passed: false, errors: []};
try {
  const page = await browser.newPage({viewport: {width: 1400, height: 1100}});
  page.on('pageerror', e => report.errors.push(e.message));
  await page.goto(base + 'index.html');
  await expect(page.getByRole('heading', {name: '有限通道与空地目标专项'})).toBeVisible();
  await page.locator('#suite').selectOption('development');
  await expect(page.locator('#cases option')).toHaveCount(42);
  await page.locator('#cases').selectOption('36');
  await expect(page.locator('#detail')).not.toContainText('undefined');
  await expect(page.locator('#detail')).not.toContainText('NaN');
  report.openGoalVisible = true;
  const response = await page.request.get(base + 'baseline.json');
  if (response.ok() && (response.headers()['content-type'] || '').includes('json')) {
    await page.locator('#suite').selectOption('independent');
    await expect(page.locator('#cases option')).toHaveCount(140);
    report.independentRows = await page.locator('#results tr').count();
    await page.locator('#cases').selectOption('80');
  }
  await page.getByRole('button', {name: '播放', exact: true}).click();
  await expect.poll(async () => Number(await page.locator('#time').inputValue())).toBeGreaterThan(0);
  await page.getByRole('button', {name: '播放', exact: true}).click();
  report.status = await page.locator('#status').textContent();
  await page.screenshot({path: '../doc/navigation-sac-posttraining/passages-evaluation-page.png'});
  expect(report.errors).toEqual([]);
  report.passed = true;
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
  await fs.writeFile('../doc/navigation-sac-posttraining/passages-browser-verification.json', JSON.stringify(report, null, 2) + '\n');
}
