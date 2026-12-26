import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Stream from 'effect/Stream';
import {expect, onTestFinished, test, vi} from 'vitest';
import {MemberDirectory, directoryLayer} from '@/accounts/directory';
import {AccountGateway} from '@/accounts/gateway';
import type {Member} from '@/accounts/identity';
import {Notices, noticesLayer} from '@/core/notices';

const owner: Member = {
  id:1, username:'owner', access:'workspace', revision:2, owner:true, disabled:false, created:0, lastLogin:1,
};
const reader: Member = {...owner, id:2, username:'reader', owner:false, access:'pending'};
const other: Member = {...reader, id:3, username:'other'};
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), {status});
const confirmed = () => new Response(null, {status:204});
function page(users: Member[], total = users.length, pageSize = 20) {
  const disabled = users.filter(member => member.disabled).length;
  const active = users.filter(member => !member.disabled && member.access !== 'pending').length;
  return reply({users, pageSize, counts:{all:total, pending:total - disabled - active, disabled, active}});
}
function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return {promise, resolve};
}

type State = Effect.Success<MemberDirectory['Service']['snapshot']>;
async function setup(send: AccountGateway['Service']['send'], actor = owner) {
  const gateway = {send, invalidate:vi.fn(), announce:vi.fn(), passwordChanged:vi.fn()};
  const refresh = vi.fn(() => {});
  const layer = directoryLayer({actor, pending:1, refresh:Effect.sync(refresh)});
  const runtime = ManagedRuntime.make(Layer.provideMerge(layer,
    Layer.merge(noticesLayer, Layer.succeed(AccountGateway, gateway))));
  onTestFinished(() => runtime.dispose());
  const directory = await runtime.runPromise(MemberDirectory);
  const notices = await runtime.runPromise(Notices);
  const run = <A>(task: Effect.Effect<A>) => runtime.runPromise(task);
  const until = async (predicate: (state: State) => boolean = state => !state.loading) => {
    await run(Stream.runHead(Stream.filter(directory.changes, predicate)));
    return run(directory.snapshot);
  };
  const open = async (id = reader.id) => {
    await until();
    await run(directory.open(id));
    return (await run(directory.snapshot)).editor!.token;
  };
  return {directory, notices, refresh, run, until, open};
}

test('only an administrator can open the directory and their own account cannot be edited', async () => {
  const send = vi.fn(async () => page([owner, reader]));
  const denied = await setup(send, reader);
  await denied.run(denied.directory.reload);
  expect((await denied.until()).error).toContain('仅管理员');
  expect(send).not.toHaveBeenCalled();
  const {directory, until, run} = await setup(send);
  await until();
  await run(directory.open(owner.id));
  await run(directory.open(123));
  expect((await run(directory.snapshot)).editor).toBeUndefined();
  expect(send).toHaveBeenCalledOnce();
});

test('a newer filter replaces the pending search and late results cannot change its page', async () => {
  const old = pending<Response>();
  let signal!: AbortSignal;
  const calls: string[] = [];
  const {directory, until, run} = await setup(async (path, init) => {
    calls.push(path);
    if (calls.length > 1) return page([reader]);
    signal = init.signal!;
    return old.promise;
  });
  await run(directory.search('  read  '));
  await run(directory.filter('pending'));
  expect(signal.aborted).toBe(true);
  old.resolve(page([owner, other]));
  const state = await until();
  expect(calls).toEqual([
    '/api/account/members?q=&filter=all&page=1',
    '/api/account/members?q=read&filter=pending&page=1',
  ]);
  expect(state.query).toEqual({term:'  read  ', filter:'pending', page:1});
  expect(state.data?.users).toEqual([reader]);
});

test('a single grant removes the final row of a filter and moves back to the last valid page', async () => {
  const started = pending<void>(), receipt = pending<Response>();
  const writes: unknown[] = [], pages: string[] = [];
  let assigned = false;
  const {directory, until, run, refresh, notices, open} = await setup(async (path, init) => {
    if (init.method === 'PATCH') {
      writes.push(JSON.parse(String(init.body)));
      started.resolve();
      return receipt.promise;
    }
    const query = new URL(path, 'https://arena.example').searchParams;
    pages.push(query.get('page')!);
    if (query.get('page') === '2') return assigned ? page([], 1, 1) : page([other], 2, 1);
    return page([reader], assigned ? 1 : 2, 1);
  });
  await until();
  await run(directory.filter('pending'));
  await until();
  await run(directory.page(2));
  const key = await open(other.id);
  await run(directory.setAccess(key, 'download'));
  const first = run(directory.save(key));
  await started.promise;
  await run(directory.save(key));
  await run(directory.close(key));
  expect((await run(directory.snapshot)).editor?.busy).toBe(true);
  expect(writes).toEqual([{access:'download', disabled:false, revision:other.revision}]);
  assigned = true;
  receipt.resolve(confirmed());
  await first;
  const state = await until();
  expect(state.editor).toBeUndefined();
  expect(state.query.page).toBe(1);
  expect(state.data?.users).toEqual([reader]);
  expect(pages).toEqual(['1','1','2','2','1']);
  expect(refresh).toHaveBeenCalledOnce();
  expect(await run(notices.snapshot)).toMatchObject([{severity:'success'}]);
});

test('disabling preserves the original grant and restoring uses the fresh revision', async () => {
  let member: Member = {...reader, access:'view'};
  const writes: unknown[] = [];
  const {directory, open, run, until} = await setup(async (_path, init) => {
    if (init.method !== 'PATCH') return page([member]);
    const body = JSON.parse(String(init.body));
    writes.push(body);
    member = {...member, disabled:body.disabled, revision:member.revision + 1};
    return confirmed();
  });
  const first = await open();
  await run(directory.setAccess(first, 'workspace'));
  await run(directory.setDisabled(first, true));
  await run(directory.setAccess(first, 'download'));
  await run(directory.save(first));
  const second = await open();
  await run(directory.setDisabled(second, false));
  await run(directory.save(second));
  expect((await until()).data?.users[0].disabled).toBe(false);
  expect(writes).toEqual([
    {access:'view', disabled:true, revision:2}, {access:'view', disabled:false, revision:3},
  ]);
});

test('conflict freezes the draft and retires history until the member is reopened at a fresh revision', async () => {
  let writes = 0;
  const {directory, open, run, until, refresh} = await setup(async (path, init) => {
    if (init.method === 'PATCH') {
      writes++;
      return reply({message:'请重新读取权限'}, 409);
    }
    if (path.endsWith('/events')) return reply({events:[{actor:'owner', previous:'pending', current:'view', created:5}]});
    return page([{...reader, revision:reader.revision + writes}]);
  });
  const first = await open();
  await run(directory.setAccess(first, 'workspace'));
  await run(directory.view(first, 'history'));
  await until(state => !!state.editor?.events);
  await run(directory.save(first));
  const stale = (await run(directory.snapshot)).editor!;
  expect(stale).toMatchObject({stale:true, error:'请重新读取权限', tab:'access', busy:false});
  expect(stale.events).toBeUndefined();
  await run(directory.save(first));
  await run(directory.close(first));
  const next = await open();
  expect(next).not.toBe(first);
  await run(directory.setDisabled(first, true));
  await run(directory.save(first));
  expect((await run(directory.snapshot)).editor).toMatchObject({stale:false, disabled:false, member:{revision:3}});
  expect(writes).toBe(1);
  expect(refresh).toHaveBeenCalledOnce();
});

test('a changed pending count detects an external revision and cancels a slow history request', async () => {
  let reads = 0, signal!: AbortSignal;
  const {directory, run, open, until} = await setup(async (path, init) => {
    if (path.endsWith('/events')) {
      signal = init.signal!;
      return new Promise<never>(() => {});
    }
    return page([{...reader, revision:++reads}]);
  });
  const key = await open();
  await run(directory.view(key, 'history'));
  await run(directory.observePending(1));
  expect(reads).toBe(1);
  await run(directory.observePending(2));
  const current = await until();
  expect(current.editor?.stale).toBe(true);
  expect(signal.aborted).toBe(true);
  expect(reads).toBe(2);
});

test('inconsistent member counts cannot expose an editable row', async () => {
  const {directory, run, until} = await setup(async () => page([reader], 0));
  expect((await until()).error).toBe('成员列表与分页统计不一致');
  await run(directory.open(reader.id));
  expect((await run(directory.snapshot)).editor).toBeUndefined();
});
