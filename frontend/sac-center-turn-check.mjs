import {firefox, expect} from '@playwright/test';
import fs from 'node:fs/promises';

const base = 'http://127.0.0.1:15173/experiments/sac-center-turn/';
const browser = await firefox.launch({headless: true});
const report = {passed: false, errors: []};
try {
  const page = await browser.newPage({viewport: {width: 1400, height: 1100}});
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(base + 'index.html');
  await expect(page.getByRole('heading', {name: '窄道与转角专项'})).toBeVisible();
  await expect(page.locator('#cases option')).toHaveCount(60);
  await expect(page.locator('#paired')).toContainText('双方共同完成 49 条');
  const candidate = await page.request.get(base + 'candidate-evaluation.json').then(r => r.json());
  const failure = candidate.records.findIndex(r => !r.is_success);
  if (failure < 0) throw Error('Expected retained timeout fixture');
  await page.locator('#cases').selectOption(String(failure));
  await expect(page.locator('#detail')).toContainText('候选：超时');
  report.independentFailureVisible = true;
  await page.locator('#suite').selectOption('development');
  await expect(page.locator('#cases option')).toHaveCount(18);
  await page.locator('#suite').selectOption('validation');
  await expect(page.locator('#cases option')).toHaveCount(60);
  const validation = await page.request.get(base + 'validation-candidate-evaluation.json').then(r => r.json());
  await page.locator('#cases').selectOption(String(validation.records.findIndex(r => r.collision)));
  await expect(page.locator('#detail')).toContainText('候选：碰撞');
  report.selectionCollisionVisible = true;
  await page.locator('#suite').selectOption('independent');
  await expect(page.locator('#cases option')).toHaveCount(60);
  await page.locator('#cases').selectOption('20');
  await expect(page.locator('#detail')).toContainText('候选：到达');
  await page.getByRole('button', {name: '播放', exact: true}).click();
  await expect.poll(async () => Number(await page.locator('#time').inputValue())).toBeGreaterThan(0);
  report.playbackProgress = Number(await page.locator('#time').inputValue());
  await page.getByRole('button', {name: '播放', exact: true}).click();
  report.tableRows = await page.locator('#results tr').count();
  report.status = await page.locator('#status').textContent();
  await page.locator('#time').fill('1000');
  await page.locator('#time').dispatchEvent('input');
  await page.screenshot({path: '../doc/navigation-sac-posttraining/behavior-evaluation-page.png'});
  expect(report.errors).toEqual([]);
  report.passed = true;
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
  await fs.writeFile('../doc/navigation-sac-posttraining/behavior-browser-verification.json', JSON.stringify(report, null, 2) + '\n');
}
