import * as Layer from 'effect/Layer';
import type {ReactNode} from 'react';
import * as testing from '@testing-library/react';
import {browserPlatform} from '@/accounts/browserSession';
import {workspaceLayer, type Services} from '@/application/workspace';
import {LocalApplication} from '@/ui/Application';

export * from '@testing-library/react';

const layer = Layer.provideMerge(workspaceLayer, browserPlatform);

// Tests render individual components as well as the full router. Give each
// render its own application lifetime without starting the account poller.
function withApplication<R extends Services>(Wrapper?: testing.RenderOptions['wrapper'], overrides?: Layer.Layer<R>) {
  const host = overrides ? Layer.merge(layer, overrides) : layer;
  return function Host({children}: {children: ReactNode}) {
    return <LocalApplication layer={host}>{Wrapper ? <Wrapper>{children}</Wrapper> : children}</LocalApplication>;
  };
}

export function render<R extends Services = never>(ui: ReactNode, options?: testing.RenderOptions & {overrides?: Layer.Layer<R>}) {
  const {overrides, ...rest} = options ?? {};
  return testing.render(ui, {...rest, wrapper: withApplication(rest.wrapper, overrides)});
}

export function renderHook<A, Props, R extends Services = never>(hook: (props: Props) => A, options?: testing.RenderHookOptions<Props> & {overrides?: Layer.Layer<R>}) {
  const {overrides, ...rest} = options ?? {};
  return testing.renderHook(hook, {...rest, wrapper: withApplication(rest.wrapper, overrides)});
}
