import * as Effect from 'effect/Effect';
import {useCallback, useMemo} from 'react';
import {browserDownload} from '../core/browserDownload';
import {useService} from '../ui/useService';
import {CanMonitor, idleMonitor, monitorLayer} from './monitor';
import type {CaptureSource} from './simulation';
import type {Binding} from './feedback';

const changes = Effect.map(CanMonitor, monitor => monitor.changes);
const stopCapture = Effect.flatMap(CanMonitor, monitor => monitor.stop);
const stopPlayback = Effect.flatMap(CanMonitor, monitor => monitor.stopReplay);
const initial = idleMonitor();

export function useMonitor(source: CaptureSource, mapping: Binding[], origin: '仿真 CAN'|'NUC 采集'|'CAN') {
  const layer = useMemo(() => monitorLayer(source, window, browserDownload, mapping), [source, mapping]);
  const {state:view, dispatch, access} = useService(layer, changes, initial);
  const stop = useCallback(() => dispatch(stopCapture), [dispatch]);
  const stopReplay = useCallback(() => dispatch(stopPlayback), [dispatch]);
  return {
    ...view, stop, stopReplay, origin:view.record?'本地记录':origin, active:view.state === 'connecting' || view.state === 'connected',
    connect: (buses: string[]) => dispatch(Effect.flatMap(CanMonitor, monitor => monitor.connect(buses))),
    dismiss: () => dispatch(Effect.flatMap(CanMonitor, monitor => monitor.dismiss)),
    freeze: () => dispatch(Effect.flatMap(CanMonitor, monitor => monitor.freeze)),
    clear: () => dispatch(Effect.flatMap(CanMonitor, monitor => monitor.clear)),
    save: () => dispatch(Effect.flatMap(CanMonitor, monitor => monitor.save)),
    openLog: (file: File) => dispatch(Effect.flatMap(CanMonitor, monitor => monitor.openLog(file))),
    series: (key: string) => access(Effect.map(CanMonitor, monitor => monitor.series(key))) ?? [],
    scrub: (at: number) => dispatch(Effect.flatMap(CanMonitor, monitor => monitor.scrub(at))),
    togglePlay: () => dispatch(Effect.flatMap(CanMonitor, monitor => monitor.togglePlay)),
  };
}
export type Monitor = ReturnType<typeof useMonitor>;
