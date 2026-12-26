import type * as Effect from 'effect/Effect';
import {createContext, useContext} from 'react';
import {isSession, type Member, type Session} from './identity';

export * from './identity';

// Only use state embedded in this uncached document. Never restore login
// or permissions from a previous page or from client storage.
export function pageSession(): Session | undefined {
  const tag = document.querySelector('script#arena-session[type="application/json"]');
  const raw = tag?.textContent;
  tag?.remove();
  if (!raw) return;
  try {
    const value = JSON.parse(raw);
    if (isSession(value)) return value;
  } catch {
    // An earlier server or missing placeholder can still use /session.
  }
}
export type Account = {
  user: Member;
  pending: number;
  refresh: (session?: Session) => Effect.Effect<void, Error>;
  signOut: Effect.Effect<void, Error>;
};
export const AccountContext = createContext<Account | null>(null);
export const useAccount = () => useContext(AccountContext);

// A hosted draft may only be restored by the same account. Unattributed
// legacy keys stay on disk for the local editor, never auto-claimed at login.
export function useStorageKey(key: string) {
  const account = useAccount();
  return account ? 'arena.account.' + account.user.id + '.' + key : key;
}
