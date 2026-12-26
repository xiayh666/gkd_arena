import * as Effect from 'effect/Effect';
import {useLayoutEffect, useMemo} from 'react';
import type {Account} from './account';
import {useService} from '../ui/useService';
import {changed, directoryLayer, initialDirectory, MemberDirectory, type MemberEditor} from './directory';
import type {Access, Member} from './identity';
import type {Filter} from './repository';

const changes = Effect.map(MemberDirectory, directory => directory.changes);

export function useMembers(actor: Member, pending: number, refresh: Account['refresh']) {
  const layer = useMemo(() => directoryLayer({actor, pending, refresh:Effect.suspend(refresh)}),
    [actor.id, actor.owner, actor.disabled, refresh]);
  const {state, ready, dispatch} = useService(layer, changes, initialDirectory);
  useLayoutEffect(() => {
    if (ready) dispatch(Effect.flatMap(MemberDirectory, service => service.observePending(pending)));
  }, [ready, pending, dispatch]);
  const send = (action: (directory: MemberDirectory['Service']) => Effect.Effect<void>) =>
    dispatch(Effect.flatMap(MemberDirectory, action));
  const {editor} = state;
  return {
    ...state.query, data:state.data, loading:state.loading, error:state.error,
    reload:() => send(service => service.reload),
    setTerm:(term: string) => send(service => service.search(term)),
    setFilter:(filter: Filter) => send(service => service.filter(filter)),
    setPage:(page: number) => send(service => service.page(page)),
    open:(id: number) => send(service => service.open(id)),
    editor:editor && {
      ...editor, changed:changed(editor),
      setTab:(tab: MemberEditor['tab']) => send(service => service.view(editor.token, tab)),
      setAccess:(access: Access) => send(service => service.setAccess(editor.token, access)),
      setDisabled:(disabled: boolean) => send(service => service.setDisabled(editor.token, disabled)),
      cancel:() => send(service => service.close(editor.token)),
      save:() => send(service => service.save(editor.token)),
    },
  };
}
