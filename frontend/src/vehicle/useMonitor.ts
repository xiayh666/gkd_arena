import {useCallback, useState} from 'react';
import {useScoped} from '../ui/useScoped';
import {idleMonitor, openMonitor} from './monitor';
import type {CaptureLink} from './simulation';

export function useMonitor(link: CaptureLink) {
  const [view, publish] = useState(idleMonitor);
  const monitor = useScoped(() => openMonitor(link, publish, window), [link]);
  const stop = useCallback(() => monitor.current?.stop(), [monitor]);
  const stopReplay = useCallback(() => monitor.current?.stopReplay(), [monitor]);
  return {
    ...view, stop, stopReplay, active:view.state === 'connecting' || view.state === 'connected',
    connect: (buses: string[]) => monitor.current?.connect(buses),
    dismiss: () => monitor.current?.dismiss(),
    freeze: () => monitor.current?.freeze(),
    clear: () => monitor.current?.clear(),
    save: () => monitor.current?.save(),
    openLog: (file: File) => monitor.current?.openLog(file),
    series: (key: string) => monitor.current?.series(key) ?? [],
    scrub: (at: number) => monitor.current?.scrub(at),
    togglePlay: () => monitor.current?.togglePlay(),
  };
}
export type Monitor = ReturnType<typeof useMonitor>;
