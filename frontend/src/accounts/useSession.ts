import {useSite} from '../ui/Application';
import {useSnapshot} from '../ui/useService';
import type {Session} from './identity';
import {Sessions} from './session';

export function useSession(initial?: Session) {
  const app = useSite();
  const session = app.read(Sessions);
  const state = useSnapshot(app, session.changes, {session: initial, failed: false});
  return {...state, refresh:session.refresh, signOut:session.signOut};
}
