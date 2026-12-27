import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import type {Member} from '../accounts/identity';
import {subscribe} from '../core/lifetime';
import {robotKey} from '../robots/robot-definition';
import type {Snapshot} from './workbench';

export const sections = ['projects', 'robots', 'devices'] as const;
export type Section = typeof sections[number];
export type Page = Section | 'users' | 'settings';
export const settingsPaths = {
  storage:'/settings',
  console:'/settings/console',
  resources:'/settings/resources',
} as const;
export type SettingsSection = keyof typeof settingsPaths;

// UI access is derived from the same policy for menus, links and redirects.
// Server-side authorization remains authoritative for each request.
export function routesFor(user?: Pick<Member, 'access' | 'owner' | 'disabled'>) {
  const admitted = !user || (!user.disabled && user.access !== 'pending');
  const workspace = admitted && (!user || user.access === 'workspace');
  const storage = workspace || (admitted && user?.access === 'download');
  const users = admitted && !!user?.owner;
  const pages: Page[] = workspace ? [...sections] : [];
  if (users) pages.push('users');
  if (admitted) pages.push('settings');
  const home = workspace ? '/projects' : admitted ? settingsPaths.resources : '/login';
  return {admitted, workspace, storage, users, pages, home};
}

export function missingSelection(directory: Snapshot['directory'], page: Section, selected: string | null) {
  if (!selected || !directory) return false;
  switch (page) {
    case 'projects': return directory.project.id !== selected && !directory.projects.some(p => p.id === selected);
    case 'robots': return !directory.catalog.robots.some(robot => robotKey(robot) === selected);
    case 'devices': return !directory.catalog.device_models.some(model => model.name === selected);
  }
}

export interface LeaveConfirmation {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly confirm: Effect.Effect<void, Error>;
}
type Guard = () => LeaveConfirmation | undefined;

const makeNavigation = Effect.sync(() => {
  const guards = new Set<Guard>();
  // Registration and the guarded service have the same scope. Each guard
  // inspects live state at the instant the router wants to leave, including
  // between a command being accepted and the next render.
  const guard = (reason: Guard) => subscribe(() => {
    const check = () => reason();
    guards.add(check);
    return () => { guards.delete(check); };
  });
  function blocked(from: string, to: string) {
    if (from === to) return;
    for (const check of guards) {
      const reason = check();
      if (reason) return reason;
    }
  }
  return {guard, blocked};
});

export class Navigation extends Context.Service<Navigation, Effect.Success<typeof makeNavigation>>()('arena/Navigation') {}
export const navigationLayer = Layer.effect(Navigation, makeNavigation);
