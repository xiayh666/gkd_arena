import type * as Layer from 'effect/Layer';
import {createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode} from 'react';
import {Sessions} from '../accounts/session';
import type {Platform, Services, WorkspaceServices} from '../application/workspace';
import {launch, type Application} from '../core/application';

type Site = Platform | Sessions;
type RootProps<R> = {layer: Layer.Layer<R>; children: ReactNode};

const Public = createContext<Application<Site> | null>(null);
const Workspace = createContext<Application<Services> | null>(null);

function required<R>(app: Application<R> | null) {
  if (!app) throw Error('应用服务尚未装配');
  return app;
}

export const useSite = () => required(useContext(Public));
export const useServices = () => required(useContext(Workspace));
export function usePlatform(): Application<Platform> {
  const site = useContext(Public);
  const workspace = useContext(Workspace);
  return required<Platform>(workspace ?? site);
}

// Starting the runtime is a commit-time operation. A replaced layer cannot
// paint children backed by the previous runtime, even for a single render.
function useRoot<R>(layer: Layer.Layer<R>) {
  const owner = useMemo(() => Symbol(), [layer]);
  const [root, set] = useState<{owner: symbol; app: Application<R>}>();
  const [failure, fail] = useState<{owner: symbol; error: Error}>();
  useLayoutEffect(() => {
    let live = true;
    set(undefined);
    fail(undefined);
    const close = launch(layer, app => {
      if (live) set({owner, app});
    }, error => {
      if (live) fail({owner, error});
    });
    return () => { live = false; void close(); };
  }, [layer, owner]);
  if (failure?.owner === owner) throw failure.error;
  return root?.owner === owner ? root.app : undefined;
}

export function SiteApplication({layer, children}: RootProps<Site>) {
  const app = useRoot(layer);
  return app ? <Public.Provider value={app}>{children}</Public.Provider> : null;
}

export function LocalApplication({layer, children}: RootProps<Services>) {
  const app = useRoot(layer);
  return app ? <Workspace.Provider value={app}>{children}</Workspace.Provider> : null;
}

export function AuthorizedApplication({layer, children}: {
  layer: Layer.Layer<WorkspaceServices, never, Platform>;
  children: ReactNode;
}) {
  const parent = useSite();
  const owner = useMemo(() => Symbol(), [parent, layer]);
  const [child, set] = useState<{owner: symbol; app: Application<Services>}>();
  useLayoutEffect(() => {
    let live = true;
    set(undefined);
    const close = parent.mount(layer, app => {
      if (live) set({owner, app});
    }, parent.read(Sessions).authorized);
    return () => { live = false; close(); };
  }, [owner, parent, layer]);
  return child?.owner === owner
    ? <Workspace.Provider value={child.app}>{children}</Workspace.Provider> : null;
}
