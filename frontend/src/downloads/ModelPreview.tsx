import { lazy, type ComponentProps } from 'react';
import { DownloadGate } from './DownloadGate';

const RobotRenderer = lazy(() => import('../robots/RobotModel'));
const DeviceRenderer = lazy(() => import('../devices/DeviceModelViewport'));

// Keep the download prompt in the small directory bundle. Load the 3D
// renderer only after the user has the requested model on this device.
type GateAction = { onDefer?: () => void };
export function RobotPreviewModel({ onDefer, ...props }: ComponentProps<typeof RobotRenderer> & GateAction) {
  const url = props.visual?.url;
  const edges = url?.split(/[?#]/)[0].replace(/\.glb$/, '-edges.bin');
  return (
    <DownloadGate urls={[url, edges]} subject={props.name} onDefer={onDefer}>
      <RobotRenderer {...props} />
    </DownloadGate>
  );
}

export function DevicePreviewModel({ onDefer, ...props }: ComponentProps<typeof DeviceRenderer> & GateAction) {
  return (
    <DownloadGate urls={[props.url]} subject="设备预览" onDefer={onDefer}>
      <DeviceRenderer {...props} />
    </DownloadGate>
  );
}
