import * as Effect from 'effect/Effect';
import {afterEach, expect, test, vi} from 'vitest';
import {RequestError} from '@/core/http';
import {lifetime} from '@/core/lifetime';
import {openRevision, type DraftRules, type DraftSnapshot} from '@/core/revisions';
import {fromPromise} from '@/core/tasks';

type Body = {name:string; weight:number};
type Doc = {revision:string; value:Body};
const original: Doc = {revision:'a', value:{name:'demo', weight:1}};
const stops: (() => void)[] = [];
afterEach(() => { for (const close of stops.splice(0)) close(); });

function open(raw: string | null, save: DraftRules<Doc, Body>['save'], delay = 60_000) {
  const rules: DraftRules<Doc, Body> = {
    value: doc => doc.value, encode: value => ({value}), decode: input => input as Doc,
    valid: body => !!body.name, save, delay,
  };
  let state!: DraftSnapshot<Doc, Body>;
  let editor!: Effect.Success<ReturnType<typeof openRevision<Doc, Body>>>;
  const storage = {get:() => raw, put:(value:string) => {raw=value;}, remove:() => {raw=null;}};
  const close = lifetime(Effect.gen(function*() {
    editor = yield* openRevision(original, rules, storage, value => {state = value;});
  }));
  stops.push(close);
  return {editor, close, storage, state:() => state};
}

test('equivalent documents with reordered object fields are clean', () => {
  const save = vi.fn();
  const m = open(JSON.stringify({revision:'outdated', value:{weight:1, name:'demo'}}), save);
  expect(m.state().dirty).toBe(false);
  expect(m.state().blocked).toBeUndefined();
  expect(m.storage.get()).toBeNull();
  m.close();
  expect(save).not.toHaveBeenCalled();
});

test('editing an older cached draft retains its base until an explicit rebase', () => {
  const save = vi.fn((revision:string, value:Body) => Effect.succeed({revision:revision + '+', value}));
  const m = open(JSON.stringify({revision:'old', value:{name:'local', weight:3}}), save);
  m.editor.modify(body => ({...body, weight:4}));
  m.editor.observe({...original, revision:'new'});
  expect(m.state().blocked).toBe('conflict');
  expect(JSON.parse(m.storage.get()!)).toMatchObject({revision:'old', value:{weight:4}});
  expect(save).not.toHaveBeenCalled();
  m.editor.retry({...original, revision:'new'});
  expect(save).toHaveBeenCalledWith('new', {name:'local', weight:4});
  expect(m.storage.get()).toBeNull();
});

test('a late commit cannot erase another editor’s cache or flush superseded edits', async () => {
  let finish!: (saved:Doc) => void;
  const save = vi.fn(() => fromPromise(() => new Promise<Doc>(resolve => {finish=resolve;})));
  const m = open(null, save, 1);
  m.editor.change({name:'leaving', weight:2});
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  m.editor.change({name:'queued', weight:3});
  m.close();
  expect(JSON.parse(m.storage.get()!)).toMatchObject({revision:'a', pause:'pending'});
  const other = JSON.stringify({revision:'a', value:{name:'other', weight:9}});
  m.storage.put(other);
  finish({revision:'b', value:{name:'leaving', weight:2}});
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(m.storage.get()).toBe(other);
  expect(save).toHaveBeenCalledOnce();
});

test('leaving preserves edits entered after submit and uses the confirmed revision exactly once', async () => {
  let finish!: (saved:Doc) => void;
  const save = vi.fn((revision:string, value:Body) => revision === 'a'
    ? fromPromise(() => new Promise<Doc>(resolve => {finish=resolve;}))
    : Effect.succeed({revision:'c', value}));
  const m = open(null, save, 1);
  m.editor.change({name:'first', weight:2});
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  m.editor.change({name:'last', weight:3});
  m.close();
  finish({revision:'b', value:{name:'normalized', weight:2}});
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save).toHaveBeenLastCalledWith('b', {name:'last', weight:3});
  expect(m.storage.get()).toBeNull();
});

test('a rejected revision is never replayed by editing, closing or restoring the page', () => {
  const save = vi.fn(() => Effect.fail(new RequestError({status:409, message:'conflict'})));
  const m = open(null, save);
  m.editor.change({name:'first', weight:2});
  m.editor.retry();
  m.editor.change({name:'newer', weight:3});
  m.close();
  const restored = open(m.storage.get(), save);
  expect(restored.state()).toMatchObject({blocked:'conflict', draft:{name:'newer'}});
  restored.close();
  expect(save).toHaveBeenCalledOnce();
});
