// Both transports preserve message boundaries. The server chooses which
// paths are legal inside a channel. Never accept a fallback host from metadata.
export type OrderedChannel = RTCDataChannel | WebSocket;
export type Link = RTCPeerConnection | SiteConnection;

export class SiteConnection {
  private readonly sockets = new Set<WebSocket>();
  connectionState: 'connected' | 'closed' = 'connected';

  private holds = 0;
  get busy() { return this.holds > 0; }
  get idle() { return !this.busy && this.sockets.size === 0; }
  // Keep the transport stable while a file, write or operator lease is active.
  hold() {
    this.holds++;
    let active=true;
    return () => {if(active){this.holds--;active=false;}};
  }
  get open() {
    return [...this.sockets].some(socket => socket.readyState===1);
  }
  createDataChannel(label: string, _options?: RTCDataChannelInit) {
    if (this.connectionState === 'closed' || location.protocol !== 'https:')
      throw Error('请通过 HTTPS 访问 Arena');
    const kind = label === 'arena-api' ? 'workspace' : label === 'arena-file' ? 'file' : '';
    if (!kind) throw Error('未知通道');
    const socket = new WebSocket('wss://' + location.host + '/api/account/channel/' + kind);
    socket.binaryType = 'arraybuffer';
    this.sockets.add(socket);
    const release = kind==='file' ? this.hold() : undefined;
    socket.addEventListener('close', () => {this.sockets.delete(socket); release?.();}, { once: true });
    return socket;
  }

  close() {
    this.connectionState = 'closed';
    for (const socket of this.sockets) socket.close();
    this.sockets.clear();
  }
}

export function isOpen(channel: OrderedChannel) {
  return channel.readyState === 'open' || channel.readyState === 1;
}
export function isClosed(channel: OrderedChannel) {
  return channel.readyState === 'closing' || channel.readyState === 'closed' ||
    channel.readyState === 2 || channel.readyState === 3;
}
