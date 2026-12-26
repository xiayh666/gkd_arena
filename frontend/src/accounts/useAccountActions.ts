import * as Effect from 'effect/Effect';
import {usePlatformService} from '../ui/useService';
import {AccountActions, actionsLayer, idleAction, type PasswordForm, type SignInForm} from './actions';
import type {Account} from './account';

const changes = Effect.map(AccountActions, service => service.changes);

export function useAccountActions() {
  const {state, dispatch} = usePlatformService(actionsLayer, changes, idleAction);
  const send = (action: (service: AccountActions['Service']) => Effect.Effect<boolean>, done?: () => void) =>
    dispatch(Effect.map(Effect.flatMap(AccountActions, action), accepted => { if (accepted) done?.(); }));

  return {
    ...state,
    reset:() => dispatch(Effect.flatMap(AccountActions, service => service.reset)),
    signIn:(form: SignInForm, admit: Account['refresh']) => send(service => service.signIn(form, admit)),
    changePassword:(form: PasswordForm, announce: boolean, done: () => void) =>
      send(service => service.changePassword(form, announce), done),
    check:(refresh: Account['refresh']) => send(service => service.check(refresh())),
    signOut:(leave: Account['signOut'], notifyError = false) => send(service => service.signOut(leave, notifyError)),
  };
}
