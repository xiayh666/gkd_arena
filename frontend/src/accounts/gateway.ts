import * as Context from 'effect/Context';

// Account traffic always uses the same-origin gateway. No workspace
// transport or private resource capability is needed by the public page.
export class AccountGateway extends Context.Service<AccountGateway, {
  readonly send: (url: string, init: RequestInit) => Promise<Response>;
  readonly invalidate: () => void;
  readonly announce: () => void;
  readonly passwordChanged: () => void;
}>()('arena/AccountGateway') {}
