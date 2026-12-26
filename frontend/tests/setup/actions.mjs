import { appendFileSync } from 'node:fs';

const titles = { unit: '单元测试', components: '组件与 Hook', integration: '工作空间集成' };

// Each Actions step runs a single Vitest project. Keep the standard console
// output and annotations, and surface totals on the workflow summary page.
export default class ActionsSummary {
  onTestRunEnd(modules, errors, reason) {
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (!summary) return;
    const project = modules[0]?.project.name;
    const counts = { passed: 0, failed: 0, skipped: 0, pending: 0 };
    for (const file of modules) {
      for (const test of file.children.allTests()) counts[test.result().state]++;
    }
    const title = titles[project] ?? 'Vitest';
    const status = reason === 'passed' ? '通过' : reason === 'failed' ? '失败' : '中断';
    const extra = errors.length ? '，另有 ' + errors.length + ' 个未捕获错误' : '';
    const line = '前端 · ' + title + '（' + status + '）　' + modules.length + ' 个文件，'
      + counts.passed + ' 通过，' + counts.failed + ' 失败，' + counts.skipped + ' 跳过，'
      + counts.pending + ' 未完成' + extra;
    appendFileSync(summary, '- ' + line + '\n');
    console.log(line);
  }
}
