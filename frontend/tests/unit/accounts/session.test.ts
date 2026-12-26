import {afterEach, expect, test, vi} from 'vitest';
import {accountRequest, type Member} from '@/accounts/account';
import {transition} from '@/accounts/session';

const user: Member = {
  id: 2, username: 'reader', owner: false, access: 'workspace', disabled: false,
  created: 0, lastLogin: 0, revision: 1,
};
afterEach(() => vi.unstubAllGlobals());

test('changing identity or leaving a protected role invalidates the entire document', () => {
  expect(transition({user}, {user: null})).toBe('replace');
  expect(transition({user}, {user: {...user, id: 3}})).toBe('replace');
  expect(transition({user}, {user: {...user, access: 'view'}})).toBe('replace');
  expect(transition({user: {...user, access: 'pending'}}, {user})).toBe('admit');
  expect(transition({user}, {user})).toBe('same');
  expect(transition({user}, {user, pending: 4})).toBe('admit');
});

test('unauthorized account responses preserve their status and only invalidate sessions outside login', async () => {
  const dispatchEvent = vi.fn();
  vi.stubGlobal('window', {dispatchEvent});
  vi.stubGlobal('fetch', async () => Response.json({message:'unauthorized'}, {status:401}));
  await expect(accountRequest('login', {method:'POST'})).rejects.toMatchObject({status:401});
  expect(dispatchEvent).not.toHaveBeenCalled();
  await expect(accountRequest('members')).rejects.toMatchObject({status:401, message:'unauthorized'});
  expect(dispatchEvent).toHaveBeenCalledOnce();
});

test('a pre-canceled request never sends a login or logout', async () => {
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  const signal = AbortSignal.abort();
  await expect(accountRequest('logout', {method:'POST', signal})).rejects.toMatchObject({name:'AbortError'});
  expect(send).not.toHaveBeenCalled();
});
