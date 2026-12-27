import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {browserDownload} from '../core/browserDownload';
import {ResourceLink} from '../downloads/connection';
import {hosted} from '../downloads/peer';
import {openAgent} from './agent';
import {agentFile, checkAgent, installAgent, installers, type Arch} from './agentUpdate';
import {AgentUpdateHost, agentUpdatesLayer, type UpdatePorts} from './agentUpdates';
import {agentURL, credential, type AgentAddress, type Nuc} from './registry';
import {checkChannel} from './agentChannel';
import {DebugHost, debugLayer} from './debug';

export const browserConnection = (scope: string, device: Nuc) => openAgent({
  user:device.user, authorize:credential(scope, device), open:() => new WebSocket(agentURL(device)),
});

export const browserChannel = ({host,port}: AgentAddress) =>
  checkChannel({host,port}, url => new WebSocket(url));

export function browserDebug(scope: string, device: Nuc) {
  const host = Effect.map(browserConnection(scope, device), link => ({link, events:window}));
  return Layer.provide(debugLayer, Layer.effect(DebugHost, host));
}

export function browserAgent(selection?: {scope:string; device:Nuc}) {
  const ports = Effect.map(ResourceLink, (resources): UpdatePorts => {
    const open = selection && browserConnection(selection.scope, selection.device);
    return {
      events:window,
      device:open && {
        localFile:!hosted,
        check:() => checkAgent(open),
        install:(previous, report, file) => installAgent(open, previous, report, resources, file),
      },
      installer:(arch:Arch, report) => Effect.gen(function*() {
        const {installer} = installers[arch];
        const bytes = yield* agentFile(arch, 'installer', count => report(count / installer.size), resources);
        return yield* browserDownload(new Blob([bytes], {type:'application/gzip'}),
          'arena-agent-linux-' + arch + '.tar.gz', 30000);
      }),
    };
  });
  return Layer.provide(agentUpdatesLayer, Layer.effect(AgentUpdateHost, ports));
}
