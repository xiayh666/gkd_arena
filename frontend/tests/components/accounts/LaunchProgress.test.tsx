import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '../../fixtures/render';
import { pageSession } from '@/accounts/account';
import {ResourcePeer} from '@/downloads/peer';
import { LaunchProgress } from '@/accounts/LaunchProgress';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('a fresh page consumes its account state once without storing it', () => {
  const tag = document.createElement('script');
  tag.type = 'application/json';
  tag.id = 'arena-session';
  const data = {
    user: {id:10, username:'viewer', owner:false, disabled:false, created:1, lastLogin:1, revision:2, access:'download'},
    peer: {index:'fixture', previews:'v1', stun:''},
  };
  tag.textContent = JSON.stringify(data);
  document.body.append(tag);
  expect(pageSession()).toEqual(data);
  expect(pageSession()).toBeUndefined();
  tag.textContent = '<!--arena-session-->';
  document.body.append(tag);
  expect(pageSession()).toBeUndefined();
  expect(document.getElementById('arena-session')).toBeNull();
});

test('launch progress reports real stages with no countdown or duration', () => {
  const step = vi.spyOn(ResourcePeer.prototype, 'openingStep').mockReturnValue(3);
  const { rerender } = render(<LaunchProgress done={2} label="正在加载工作空间" />);
  const meter = screen.getByRole('progressbar', { name: '启动进度' });
  expect(meter).toHaveAttribute('aria-valuenow', '2');
  expect(meter).toHaveAttribute('aria-valuemax', '6');
  for (const [n, text] of [[3, '正在联系一体机'], [4, '正在建立直连'], [5, '正在读取项目目录']] as const) {
    step.mockReturnValue(n);
    rerender(<LaunchProgress embedded label="正在读取项目目录" />);
    expect(screen.getByText(text)).toBeVisible();
    expect(screen.getByText(n + ' / 6')).toBeVisible();
    expect(meter).toHaveAttribute('aria-valuenow', String(n));
    expect(meter.querySelectorAll('.done')).toHaveLength(n);
    expect(screen.getByRole('status')).not.toHaveTextContent(/剩余|预计|分钟|秒|倒计时/);
  }
});
