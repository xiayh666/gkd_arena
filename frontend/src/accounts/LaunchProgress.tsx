import { useSyncExternalStore, type ReactNode } from 'react';
import {ResourceLink} from '../downloads/connection';
import {usePlatform} from '../ui/Application';

type Props = {
  label: string;
  /** Completed milestones. Omit during direct connection setup. */
  done?: number;
  total?: number;
  embedded?: boolean;
  action?: ReactNode;
};

export function LaunchProgress({ label, done, total = 6, embedded, action }: Props) {
  const peer = usePlatform().read(ResourceLink);
  const connected = useSyncExternalStore(peer.subscribe, peer.openingStep);
  const site = useSyncExternalStore(peer.subscribe, peer.viaSite);
  const completed = done ?? connected;
  const message = done !== undefined || connected === 5 ? label
    : site ? '正在通过网站连接' : connected === 4 ? '正在建立直连' : '正在联系一体机';
  return (
    <div className={embedded ? 'arena-opening embedded' : 'arena-opening'} role="status">
      <strong>GKD Arena</strong>
      <div className="arena-meter">
        <div className="row">
          <span>{message}</span>
          <span className="count">{completed} / {total}</span>
        </div>
        <div className="track" role="progressbar" aria-label="启动进度" aria-valuemin={0}
          aria-valuemax={total} aria-valuenow={completed} aria-valuetext={message + '，已完成 ' + completed + ' 项，共 ' + total + ' 项'}>
          {Array.from({ length: total }, (_, i) => <i key={i} className={i < completed ? 'done' : undefined} />)}
        </div>
      </div>
      <div className="again">{action ?? <a href="">重新加载</a>}</div>
    </div>
  );
}
