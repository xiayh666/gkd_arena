// Browser simulation only. A packet's freshness and a controller's right to
// send the next packet are separate. Use wall time even if physics stalls.
export const receiverTimeouts = {lease_timeout_ms:500, frame_timeout_ms:100} as const;
export type Receiver = {
  token:string; sequence:number; expires:number; fresh:number; packet:Uint8Array | null;
};
export function claimReceiver(token:string, time:number):Receiver {
  return {token, sequence:0, expires:time + receiverTimeouts.lease_timeout_ms, packet:null, fresh:0};
}

export function expireReceiver(owner:Receiver, time:number) {
  if (time >= owner.expires) {
    owner.packet = null;
    return 'lease';
  }
  if (owner.packet && time >= owner.fresh) {
    owner.packet = null;
    return 'frame';
  }
}

export function receiveFrame(owner:Receiver, time:number, sentAt:number, sequence:number, encode:()=>Uint8Array) {
  if (time >= owner.expires) throw Error('remote lease expired or revoked');
  if (!Number.isSafeInteger(sequence) || sequence <= owner.sequence) throw Error('remote sequence must increase');
  if (!Number.isFinite(sentAt) || sentAt > time + 5) throw Error('遥控帧时间戳无效。');
  const fresh = sentAt + receiverTimeouts.frame_timeout_ms;
  // Reject a backed-up message without refreshing the lease, acknowledging
  // input, encoding a command, or discarding a newer usable packet.
  if (time >= fresh || fresh < owner.fresh) return false;
  const packet = encode();
  Object.assign(owner, {sequence, packet, fresh, expires:time + receiverTimeouts.lease_timeout_ms});
  return true;
}
