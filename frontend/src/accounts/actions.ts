import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {Notices} from '../core/notices';
import {AccountGateway} from './gateway';
import {passwordIssue, validName, type Session} from './identity';
import {authenticate, messageFor, updatePassword} from './repository';

interface Fields {
  readonly password: string;
  readonly confirm: string;
}
export interface SignInForm extends Fields {
  readonly register: boolean;
  readonly name: string;
}
export interface PasswordForm extends Fields {
  readonly current: string;
}

const mismatch = '两次密码输入不一致';
export function signInIssues({register, name, password, confirm}: SignInForm) {
  return {
    name:!name.trim() ? '请输入用户名' : validName.test(name.trim()) ? '' : '请输入 2 至 32 个字符，以汉字、字母或数字开头',
    password:register ? passwordIssue(password) : !password ? '请输入密码' : '',
    confirm:register && password !== confirm ? mismatch : '',
  };
}
export function passwordIssues({current, password, confirm}: PasswordForm) {
  return {
    current:current ? '' : '请填写当前密码',
    password:passwordIssue(password) || (password === current ? '新密码应与当前密码不同' : ''),
    confirm:password === confirm ? '' : mismatch,
  };
}

// Passwords belong to the input elements and one submitted request. The
// observable state never retains field values, request bodies or raw errors.
export const idleAction = {busy:false, checked:false, waiting:false, error:''};
type State = typeof idleAction;
export const passwordChanged = '密码已更新，其他设备已退出登录';

const make = Effect.gen(function*() {
  const gateway = yield* AccountGateway;
  const notices = yield* Notices;
  const state = yield* SubscriptionRef.make(idleAction);
  const timer = yield* FiberHandle.make<void, never>();
  const patch = (value: Partial<State>) => SubscriptionRef.update(state, current => ({...current, ...value}));

  function submit(
    task: Effect.Effect<void, Error, AccountGateway>,
    options: {issues?: Record<string, string>; check?: boolean; notifyError?: boolean} = {},
  ) {
    const valid = !options.issues || !Object.values(options.issues).some(Boolean);
    const reserve = SubscriptionRef.modify(state, (current): [boolean, State] => current.busy ? [false, current]
      : [valid, {...idleAction, busy:valid, checked:true}]);
    return Effect.acquireUseRelease(reserve, accepted => Effect.gen(function*() {
      if (!accepted) return false;
      yield* FiberHandle.clear(timer);
      return yield* Effect.matchEffect(Effect.provideService(task, AccountGateway, gateway), {
        onFailure: error => {
          const message = messageFor(error);
          return Effect.as(options.notifyError ? notices.post(message, 'error') : patch({error:message}), false);
        },
        onSuccess: () => Effect.gen(function*() {
          if (options.check) {
            yield* patch({waiting:true});
            yield* FiberHandle.run(timer, Effect.delay(patch({waiting:false}), 3500));
          }
          return true;
        }),
      });
    }), accepted => accepted ? patch({busy:false}) : Effect.void);
  }

  const signIn = (form: SignInForm, admit: (receipt?: Session) => Effect.Effect<void, Error>) =>
    submit(Effect.gen(function*() {
      const result = yield* authenticate(form.register, form.name, form.password);
      // Switching from the form to the workspace can unmount this view in
      // the middle of admission. Announce only a completed admission.
      yield* Effect.uninterruptible(Effect.andThen(admit(result), Effect.sync(gateway.announce)));
    }), {issues:signInIssues(form)});

  const changePassword = (form: PasswordForm, announce: boolean) => submit(Effect.gen(function*() {
    yield* updatePassword(form.current, form.password);
    gateway.passwordChanged();
    if (announce) yield* notices.post(passwordChanged, 'success');
  }).pipe(Effect.withSpan('Accounts.changePassword')), {issues:passwordIssues(form)});

  return {
    changes:SubscriptionRef.changes(state), snapshot:SubscriptionRef.get(state),
    reset:SubscriptionRef.update(state, current => current.busy ? current : idleAction),
    signIn, changePassword,
    check:(action: Effect.Effect<void, Error>) => submit(action, {check:true}),
    signOut:(action: Effect.Effect<void, Error>, notifyError: boolean) => submit(action, {notifyError}),
  };
});

export class AccountActions extends Context.Service<AccountActions, Effect.Success<typeof make>>()('arena/AccountActions') {}
export const actionsLayer = Layer.effect(AccountActions, make);
