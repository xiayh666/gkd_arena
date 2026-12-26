import * as Effect from 'effect/Effect';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {expect, test} from 'vitest';
import {ResourceLink, resourceLayer} from '@/downloads/connection';

test('separate site mounts have independent peers and the old scope can never reconnect', async () => {
  const first = ManagedRuntime.make(resourceLayer);
  const second = ManagedRuntime.make(resourceLayer);
  try {
    const old = await first.runPromise(ResourceLink);
    const current = await second.runPromise(ResourceLink);
    expect(old).not.toBe(current);
    old.configure(3, {stun:'', previews:''});
    current.configure(4, {stun:'', previews:''});
    old.close();
    expect(old.accountId).toBe(3);
    await first.dispose();
    expect(old.accountId).toBeUndefined();
    expect(current.accountId).toBe(4);
    old.configure(4, {stun:'', previews:'', fallback:'wss'});
    await expect(Effect.runPromise(old.connect)).rejects.toThrow();
    expect(old.accountId).toBeUndefined();
    current.revoke();
    expect(current.accountId).toBeUndefined();
    await expect(second.runPromise(current.connect)).rejects.toThrow();
  } finally {
    await first.dispose();
    await second.dispose();
  }
});
