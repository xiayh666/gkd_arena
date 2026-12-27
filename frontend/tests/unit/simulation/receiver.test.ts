import {expect, test, vi} from 'vitest';
import {claimReceiver, expireReceiver, receiveFrame} from '@/simulation/receiver';

test('a frame gap silences only its packet and the same lease can deliver a new command', () => {
  const pad = claimReceiver('owner', 0);
  const old = Uint8Array.of(10), fresh = Uint8Array.of(20);
  expect(receiveFrame(pad, 12, 10, 1, () => old)).toBe(true);
  expect(expireReceiver(pad, 109)).toBeUndefined();
  expect(pad.packet).toBe(old);
  expect(expireReceiver(pad, 110)).toBe('frame');
  expect(pad.packet).toBeNull();
  expect(expireReceiver(pad, 120)).toBeUndefined();
  const encode = vi.fn(() => old);
  expect(receiveFrame(pad, 125, 23, 2, encode)).toBe(false);
  expect(encode).not.toHaveBeenCalled();
  expect(pad.expires).toBe(512);
  expect(receiveFrame(pad, 135, 131, 3, () => fresh)).toBe(true);
  expect(pad.packet).toBe(fresh);
  expect(pad.token).toBe('owner');
  expect(pad.expires).toBe(635);
});

test('old, duplicate, future, invalid and late commands cannot renew control or replace fresh data', () => {
  const pad = claimReceiver('owner', 0);
  const first = Uint8Array.of(1);
  receiveFrame(pad, 30, 30, 1, () => first);
  const encode = vi.fn(() => first);
  expect(() => receiveFrame(pad, 31, 30, 1, encode)).toThrow('increase');
  expect(receiveFrame(pad, 31, 29, 2, encode)).toBe(false);
  for (const sent of [37, NaN, Infinity]) expect(() => receiveFrame(pad, 31, sent, 3, encode)).toThrow('时间戳');
  expect(() => receiveFrame(pad, 35, 34, 4, () => {throw Error('invalid');})).toThrow('invalid');
  expect(pad.sequence).toBe(1);
  expect(pad.packet).toBe(first);
  expect(expireReceiver(pad, 530)).toBe('lease');
  expect(pad.packet).toBeNull();
  expect(() => receiveFrame(pad, 531, 531, 5, encode)).toThrow('expired');
  expect(encode).not.toHaveBeenCalled();
});
