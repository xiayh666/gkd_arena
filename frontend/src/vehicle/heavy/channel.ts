import type {AgentEvent, AgentLink} from '../agent';
import {ticketLifetime, type BenchAction, type BenchReply, type HeavySnapshot} from './protocol';

export interface BenchClock {
  now(): number;
  schedule(fn: () => void, ms: number): () => void;
}

export interface Receipt {
  readonly sentAt: number;
  readonly snapshot: HeavySnapshot;
  readonly lease?: string;
  readonly confirmation?: string;
}
const refusal = {
  unavailable:'车载 NUC 没有可用的左臂台架。',
  busy:'台架正由其他操作员使用。',
  expired:'台架授权已过期。',
  rejected:'台架拒绝了本次请求。',
};
const malformed = '台架回执不匹配。';
const timedOut = '台架未及时应答。';
const offline = '台架连接已断开。';

// Exactly one live request. Release supersedes a pending pulse or target,
// whose acknowledgement must never refresh either the ticket or the UI.
export function benchChannel(link: AgentLink, clock: BenchClock, lost: (reason: string) => void) {
  let id = 0;
  let ticket: {value:string; deadline:number} | undefined;
  let pending: {receive(reply: BenchReply): void; reject(reason: string): void} | undefined;

  function receive(event: AgentEvent) {
    if (event.type === 'bench') {
      if (event.id < id || (event.id === id && !pending)) return;
      if (event.id === id && pending) return pending.receive(event);
    }
    const reason = event.type === 'offline' ? event.reason || offline : malformed;
    pending?.reject(reason);
    lost(reason);
  }

  function exchange(request: BenchAction, stopAt = Infinity): Promise<Receipt> {
    return new Promise((resolve, reject) => {
      const action = request.action;
      if (pending) {
        if (action !== 'release') return reject(Error('上次请求尚未完成。'));
        pending.reject('已撤销请求。');
      }
      const sentAt = clock.now();
      const auth = action === 'claim' || action === 'send';
      const previous = ticket;
      ticket = undefined;
      if (sentAt >= stopAt || (auth && (!previous || sentAt >= previous.deadline)))
        return reject(Error(refusal.expired));
      const deadline = Math.min(stopAt, sentAt + (auth ? ticketLifetime : 500));
      const message = {type:'bench' as const, id:++id, request, ...(auth ? {ticket:previous!.value} : {})};
      const cancel = clock.schedule(() => fail(timedOut), deadline - sentAt);
      function finish() { cancel(); pending = undefined; }
      function fail(reason: string) { finish(); reject(Error(reason)); }
      function accept(reply: BenchReply) {
        if (reply.state !== 'ok') return fail(refusal[reply.state]);
        if (!reply.snapshot || (action === 'claim') !== !!reply.lease ||
            (action !== 'release') !== !!reply.ticket ||
            (reply.ticket && (reply.ticket === previous?.value || reply.ticket === reply.lease ||
              ('lease' in request && reply.ticket === request.lease)))) return fail(malformed);
        // Keep a late claim only long enough for remoteLease to release it.
        // Never start sending on a ticket that might have expired in transit.
        const now = clock.now();
        if (now >= deadline && action !== 'claim') return fail(timedOut);
        if (reply.ticket && now < sentAt + ticketLifetime)
          ticket = {value:reply.ticket, deadline:sentAt + ticketLifetime};
        finish();
        resolve({snapshot:reply.snapshot, sentAt, lease:reply.lease, confirmation:reply.confirmation});
      }
      const slot = pending = {receive:accept, reject:fail};
      try {
        if (!link.send(message) && pending === slot) fail('台架通道繁忙或连接已断开。');
      } catch {
        if (pending === slot) fail(offline);
      }
    });
  }

  function close() {
    pending?.reject(offline);
    ticket = undefined;
    link.disconnect();
  }
  return {receive, exchange, close};
}
