// OpenSSH ProxyCommand for the existing HTTPS tunnel. Node 22+, no packages.
// Only the dedicated SSH receiver is routed. SSH verifies its pinned host key.
import { once } from 'node:events';

const address = new URL(process.argv[2]);
if (address.protocol !== 'wss:' || address.pathname !== '/.well-known/arena-delivery'
    || address.username || address.password || address.search || address.hash) {
  throw new Error('Expected the Arena delivery WebSocket URL');
}
const ws = new WebSocket(address);
ws.binaryType = 'arraybuffer';
const timer = setTimeout(() => process.exit(1), 15000);
ws.addEventListener('error', () => {
  console.error('Arena delivery tunnel unavailable');
  process.exit(1);
});
ws.addEventListener('close', () => {
  process.stdin.destroy();
  process.stdout.end();
});
process.stdout.on('error', () => process.exit(1));
ws.addEventListener('message', ({ data }) => {
  if (!(data instanceof ArrayBuffer)) process.exit(1);
  process.stdout.write(Buffer.from(data));
});
await once(ws, 'open');
clearTimeout(timer);
for await (const data of process.stdin) {
  if (ws.readyState !== WebSocket.OPEN) break;
  ws.send(data);
  while (ws.bufferedAmount > 512 * 1024 && ws.readyState === WebSocket.OPEN)
    await new Promise(resolve => setTimeout(resolve, 10));
}
if (ws.readyState === WebSocket.OPEN) ws.close();
