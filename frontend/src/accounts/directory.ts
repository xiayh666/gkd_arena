import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {Notices} from '../core/notices';
import {AccountGateway} from './gateway';
import type {Access, Member} from './identity';
import {AccountError, editMember, historyOf, members, messageFor, type Filter} from './repository';

type Page = Effect.Success<ReturnType<typeof members>>;
type Events = Effect.Success<ReturnType<typeof historyOf>>;
interface Search {
  readonly term: string;
  readonly filter: Filter;
  readonly page: number;
}
export interface MemberEditor {
  readonly token: symbol;
  readonly member: Member;
  readonly access: Access;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly stale: boolean;
  readonly error: string;
  readonly tab: 'access' | 'history';
  readonly events?: Events;
  readonly historyError?: string;
}
interface DirectoryState {
  readonly query: Search;
  readonly loading: boolean;
  readonly error: string;
  readonly data?: Page;
  readonly editor?: MemberEditor;
}
interface Host {
  readonly actor: Member;
  readonly pending: number;
  readonly refresh: Effect.Effect<void, Error>;
}

export const initialDirectory: DirectoryState = {
  query:{term:'', filter:'all', page:1}, loading:true, error:'',
};
export const changed = (edit: MemberEditor) =>
  edit.access !== edit.member.access || edit.disabled !== edit.member.disabled;

function invalidate(editor: MemberEditor, error: string): MemberEditor {
  return {...editor, stale:true, error, tab:'access', events:undefined, historyError:undefined};
}

const make = (host: Host) => Effect.gen(function*() {
  const gateway = yield* AccountGateway;
  const notices = yield* Notices;
  const state = yield* SubscriptionRef.make(initialDirectory);
  const listing = yield* FiberHandle.make<void, never>();
  const history = yield* FiberHandle.make<void, never>();
  const sync = yield* FiberHandle.makeRuntime<never, never, void>();
  const snapshot = SubscriptionRef.get(state);
  const allowed = host.actor.owner && !host.actor.disabled;
  let pending = host.pending;

  function edit(token: symbol, change: (editor: MemberEditor) => MemberEditor) {
    return SubscriptionRef.update(state, current => current.editor?.token === token
      ? {...current, editor:change(current.editor)} : current);
  }

  const read = Effect.fn('Members.read')(function*(query: Search, debounce: boolean) {
    if (debounce) yield* Effect.sleep(240);
    let page = query.page;
    for (;;) {
      const data = yield* members(query.term, query.filter, page);
      // An authorization change can remove the last row from a filter. Move
      // directly to the last valid page before exposing the new result.
      if (page > data.pages) {
        page = data.pages;
        continue;
      }
      const stale = yield* SubscriptionRef.modify(state, (current): [boolean, DirectoryState] => {
        if (current.query !== query) return [false, current];
        let editor = current.editor;
        const previous = editor;
        if (editor && !editor.stale && !editor.busy) {
          const {id} = editor.member;
          const row = data.users.find(user => user.id === id);
          if (!row || row.revision !== editor.member.revision || row.owner)
            editor = invalidate(editor, '用户权限已变化，请刷新列表后重试');
        }
        return [editor !== previous, {...current, data, query:{...query, page}, loading:false, error:'', editor}];
      });
      if (stale) yield* FiberHandle.clear(history);
      return;
    }
  });

  const load = Effect.fn('Members.load')(function*(patch?: Partial<Search>, updateSession = false) {
    if (!allowed) return;
    const query = yield* SubscriptionRef.modify(state, (current): [Search | undefined, DirectoryState] => {
      if (current.editor?.busy || (patch && current.editor)) return [undefined, current];
      const next = {...current.query, ...patch};
      if (next.page < 1 || !Number.isSafeInteger(next.page) || next.page > 100000) return [undefined, current];
      return [next, {...current, query:next, loading:true, error:'', data:patch ? undefined : current.data}];
    });
    if (!query) return;
    const task = Effect.provideService(read(query, !!patch?.term), AccountGateway, gateway);
    yield* FiberHandle.run(listing, Effect.catch(task, error => SubscriptionRef.update(state, current =>
      current.query === query ? {...current, loading:false, error:messageFor(error)} : current)));
    if (updateSession) sync(Effect.ignore(host.refresh));
  });
  const observePending = (count: number) => Effect.suspend(() => {
    if (pending === count) return Effect.void;
    pending = count;
    return load();
  });

  const open = (id: number) => SubscriptionRef.update(state, current => {
    const member = current.data?.users.find(user => user.id === id);
    if (!allowed || !member || member.owner || member.id === host.actor.id || current.editor) return current;
    return {...current, editor:{
      token:Symbol(), member, access:member.access, disabled:member.disabled,
      busy:false, stale:false, error:'', tab:'access' as const,
    }};
  });

  const view = Effect.fn('Members.history')(function*(token: symbol, tab: MemberEditor['tab']) {
    const {editor} = yield* snapshot;
    if (editor?.token !== token || editor.busy) return;
    yield* FiberHandle.clear(history);
    yield* edit(token, current => ({...current, tab, events:undefined, historyError:undefined}));
    if (tab !== 'history') return;
    yield* FiberHandle.run(history, Effect.matchEffect(
      Effect.provideService(historyOf(editor.member.id), AccountGateway, gateway), {
        onSuccess: events => edit(token, current => current.tab === 'history' ? {...current, events} : current),
        onFailure: error => edit(token, current => current.tab === 'history'
          ? {...current, historyError:messageFor(error)} : current),
      }));
  });
  const close = Effect.fn('Members.close')(function*(token: symbol) {
    const editor = yield* SubscriptionRef.modify(state, (current): [MemberEditor | undefined, DirectoryState] =>
      current.editor?.token !== token || current.editor.busy ? [undefined, current]
        : [current.editor, {...current, editor:undefined, data:current.editor.stale ? undefined : current.data}]);
    if (!editor) return;
    yield* FiberHandle.clear(history);
    if (editor.stale) yield* load(undefined, true);
  });

  // The token identifies a single opening of a dialog. A stale callback
  // cannot apply an edit to a new dialog, even for the same account.
  const setAccess = (token: symbol, access: Access) => edit(token, current =>
    current.busy || current.stale || current.disabled ? current : {...current, access, error:''});
  const setDisabled = (token: symbol, disabled: boolean) => edit(token, current =>
    current.busy || current.stale ? current : {
      ...current, disabled, access:disabled ? current.member.access : current.access, error:'',
    });

  const save = Effect.fn('Members.save')(function*(token: symbol) {
    const reserve = SubscriptionRef.modify(state, (current): [MemberEditor | undefined, DirectoryState] => {
      const editor = current.editor;
      if (editor?.token !== token || editor.busy || editor.stale || !changed(editor)) return [undefined, current];
      return [editor, {...current, loading:false, editor:{...editor, busy:true, error:''}}];
    });
    yield* Effect.acquireUseRelease(reserve, editor => Effect.gen(function*() {
      if (!editor) return;
      yield* FiberHandle.clear(listing);
      const {member, access, disabled} = editor;
      yield* Effect.matchEffect(Effect.provideService(editMember(member, access, disabled), AccountGateway, gateway), {
        onFailure: error => Effect.gen(function*() {
          const stale = error instanceof AccountError && (error.status === 409 || error.status === 404);
          if (stale) yield* FiberHandle.clear(history);
          yield* edit(token, current => stale ? invalidate(current, messageFor(error)) : {...current, error:messageFor(error)});
        }),
        onSuccess: () => Effect.gen(function*() {
          yield* FiberHandle.clear(history);
          yield* SubscriptionRef.update(state, current => ({...current, editor:undefined, data:undefined}));
          yield* notices.post(disabled ? '已停用 ' + member.username + '，所有会话均已退出'
            : member.username + ' 的权限已更新', 'success');
          yield* load(undefined, true);
        }),
      });
    }), editor => editor ? edit(token, current => ({...current, busy:false})) : Effect.void);
  });

  if (allowed) yield* load();
  else yield* SubscriptionRef.update(state, current => ({...current, loading:false, error:'仅管理员可管理用户'}));
  return {
    changes:SubscriptionRef.changes(state), snapshot, observePending,
    search:(term: string) => load({term, page:1}), filter:(filter: Filter) => load({filter, page:1}),
    page:(page: number) => load({page}), reload:load(undefined, true),
    open, view, close, setAccess, setDisabled, save,
  };
});

export class MemberDirectory extends Context.Service<MemberDirectory, Effect.Success<ReturnType<typeof make>>>()('arena/Members') {}
export const directoryLayer = (host: Host) => Layer.effect(MemberDirectory, make(host));
