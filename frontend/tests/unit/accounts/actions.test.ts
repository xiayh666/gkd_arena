import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {expect, onTestFinished, test, vi} from 'vitest';
import {AccountActions, actionsLayer, passwordIssues, signInIssues} from '@/accounts/actions';
import {AccountGateway} from '@/accounts/gateway';
import type {Member} from '@/accounts/identity';
import {Notices, noticesLayer} from '@/core/notices';

const user: Member = {
  id:12, username:'reader', owner:false, disabled:false, access:'pending', revision:1, created:1, lastLogin:0,
};
const form = {register:true, name:' reader ', password:'Example012', confirm:'Example012'};
const change = {current:'Previous012', password:form.password, confirm:form.confirm};
const empty = () => new Response(null, {status:204});
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {status});

async function setup(send: AccountGateway['Service']['send']) {
  const gateway = {send, invalidate:vi.fn(), announce:vi.fn(), passwordChanged:vi.fn()};
  const runtime = ManagedRuntime.make(Layer.provideMerge(actionsLayer,
    Layer.merge(noticesLayer, Layer.succeed(AccountGateway, gateway))));
  onTestFinished(() => runtime.dispose());
  const actions = await runtime.runPromise(AccountActions);
  const run = <A>(task: Effect.Effect<A>) => runtime.runPromise(task);
  const notices = await runtime.runPromise(Notices);
  return {gateway, actions, run, notices};
}

test('invalid or mismatched fields stay local and do not enter the observable state', async () => {
  const send = vi.fn(async () => empty());
  const {actions, run} = await setup(send);
  const invalid = {...form, name:'', confirm:'typo'};
  expect(signInIssues(invalid)).toMatchObject({name:'请输入用户名', confirm:'两次密码输入不一致'});
  expect(await run(actions.signIn(invalid, () => Effect.void))).toBe(false);
  expect(await run(actions.changePassword({...change, current:change.password}, false))).toBe(false);
  expect(passwordIssues({...change, current:''}).current).toBe('请填写当前密码');
  expect(send).not.toHaveBeenCalled();
  expect(await run(actions.snapshot)).toEqual({busy:false, checked:true, error:'', waiting:false});
  await run(actions.reset);
  expect((await run(actions.snapshot)).checked).toBe(false);
});

test('registration owns one request and waits for admission before notifying other tabs', async () => {
  const send = vi.fn(async (_path: string, _init: RequestInit) => json({user}));
  const {actions, run, gateway} = await setup(send);
  let finish!: () => void;
  const entering = new Promise<void>(resolve => { finish = resolve; });
  const admit = vi.fn(() => Effect.promise(() => entering));
  const first = run(actions.signIn(form, admit));
  await vi.waitFor(() => expect(admit).toHaveBeenCalledExactlyOnceWith({user}));
  expect((await run(actions.snapshot)).busy).toBe(true);
  expect(await run(actions.signIn(form, admit))).toBe(false);
  expect(gateway.announce).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toBe('/api/account/register');
  expect(JSON.parse(String(send.mock.calls[0][1].body))).toEqual({username:user.username, password:form.password});
  finish();
  expect(await first).toBe(true);
  expect(gateway.announce).toHaveBeenCalledOnce();
  expect((await run(actions.snapshot)).busy).toBe(false);
});

test('login rejects a missing identity and a failed admission, then accepts the legacy empty response', async () => {
  const send = vi.fn(async () => empty()).mockResolvedValueOnce(json({user:null}));
  const {actions, run, gateway} = await setup(send);
  const login = {...form, register:false, confirm:''};
  expect(await run(actions.signIn(login, () => Effect.void))).toBe(false);
  expect((await run(actions.snapshot)).error).toBe('登录状态响应无效');
  expect(await run(actions.signIn(login, () => Effect.fail(Error('offline'))))).toBe(false);
  expect(gateway.announce).not.toHaveBeenCalled();
  const admit = vi.fn(() => Effect.void);
  expect(await run(actions.signIn(login, admit))).toBe(true);
  expect(admit).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(gateway.announce).toHaveBeenCalledOnce();
  expect((await run(actions.snapshot)).error).toBe('');
});

test('a rejected password change never closes the link or reports success', async () => {
  const send = vi.fn(async () => empty()).mockResolvedValueOnce(json({message:'当前密码无效'}, 403));
  const {actions, run, gateway, notices} = await setup(send);
  expect(await run(actions.changePassword(change, true))).toBe(false);
  expect(await run(actions.snapshot)).toMatchObject({busy:false, error:'当前密码无效'});
  expect(gateway.passwordChanged).not.toHaveBeenCalled();
  expect(await run(notices.snapshot)).toEqual([]);
  expect(await run(actions.changePassword(change, true))).toBe(true);
  expect(gateway.passwordChanged).toHaveBeenCalledOnce();
  expect(await run(notices.snapshot)).toMatchObject([{severity:'success'}]);
});

test('waiting and account menu share sign-out errors with the appropriate presentation', async () => {
  const {actions, run, notices} = await setup(async () => empty());
  expect(await run(actions.check(Effect.void))).toBe(true);
  expect((await run(actions.snapshot)).waiting).toBe(true);
  const offline = Effect.fail(Error('untrusted body'));
  expect(await run(actions.signOut(offline, false))).toBe(false);
  expect(await run(actions.snapshot)).toMatchObject({waiting:false, error:'连接失败，请检查网络后重试'});
  expect(await run(notices.snapshot)).toEqual([]);
  expect(await run(actions.signOut(offline, true))).toBe(false);
  expect((await run(actions.snapshot)).error).toBe('');
  expect(await run(notices.snapshot)).toMatchObject([{severity:'error', message:'连接失败，请检查网络后重试'}]);
});
