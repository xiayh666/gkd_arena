import * as Effect from 'effect/Effect';
import {attempt, fromPromise} from '../core/tasks';
import {useServices} from '../ui/Application';
import {ResourceLink} from '../downloads/connection';
import { useEffect, useRef, useState } from 'react';
import { Box, Skeleton } from '@mui/material';
import { useDownloads } from '../downloads/DownloadGate';
import { previewTask } from '../downloads/devicePreview';
import { hosted } from '../downloads/peer';
import { useThumbnail } from '../downloads/thumbnail';
import MotorIcon from './MotorIcon';
import type { prepareCard } from './device-card-renderer';

type CardModel = Awaited<ReturnType<typeof prepareCard>>;
type Props = { url: string; name: string; frame?: string };

export default function DeviceCardPreview({ url, name, frame }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const camera = useRef({ azimuth: Math.atan2(-1.4, 1.1), elevation: 0.47 });
  const drag = useRef<{ id: number; x: number; y: number; azimuth: number; elevation: number } | null>(null);
  const moved = useRef(false);
  const redraw = useRef<() => void>(() => {});
  const [status, setStatus] = useState<'loading' | 'ready' | 'fallback'>('loading');
  const [round, retry] = useState(0);
  const app = useServices();
  const link = app.read(ResourceLink);
  const library = useDownloads();
  const file = library.asset(url);
  const installedOnly = file && !file.preview && library.installed.has(file.sha256);
  const poster = useThumbnail({ url: 'preview-' + url.split('/').pop(), poster: '' });

  useEffect(() => {
    const node = canvas.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    setStatus('loading');
    let stop = () => {};
    let model: CardModel | undefined;
    let visible = false, started = false, tick = 0;
    const draw = () => {
      tick = 0;
      if (!model || !visible || !node.clientWidth || !node.clientHeight) return;
      const ratio = Math.min(2, window.devicePixelRatio || 1, 840 / Math.max(node.clientWidth, node.clientHeight));
      const width = Math.round(node.clientWidth * ratio), height = Math.round(node.clientHeight * ratio);
      if (node.width !== width || node.height !== height) {
        node.width = width;
        node.height = height;
      }
      const context = node.getContext('2d');
      if (!context) throw Error('无法绘制设备预览');
      model.draw(context, camera.current.azimuth, camera.current.elevation);
      setStatus('ready');
    };
    const schedule = () => {
      if (model && visible && !tick) tick = requestAnimationFrame(draw);
    };
    redraw.current = schedule;
    const load = Effect.scoped(Effect.gen(function*() {
      const [source, renderer] = yield* Effect.all([
        previewTask(url),
        fromPromise(() => import('./device-card-renderer')),
      ], {concurrency: 'unbounded'});
      if (!source) return yield* Effect.fail(Error('设备预览不可用'));
      // GLTF parsing may finish after unmount. Always release the resulting
      // instance, even when the directory lost its last visible card.
      model = yield* Effect.acquireRelease(
        fromPromise(signal => renderer.prepareCard(source, signal)),
        card => Effect.sync(() => { model = undefined; card.dispose(); }),
      );
      yield* attempt(draw);
      yield* Effect.never;
    }));
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (!visible) return;
      if (started) return schedule();
      started = true;
      stop = app.observe(load, {success: () => {}, failure: () => setStatus('fallback')});
    });
    observer.observe(node);
    const resize = new ResizeObserver(schedule);
    resize.observe(node);
    return () => {
      stop();
      cancelAnimationFrame(tick);
      observer.disconnect();
      resize.disconnect();
    };
  }, [app, url, round, installedOnly, file?.sha256, file?.preview?.sha256]);

  useEffect(() => {
    if (status !== 'fallback' || !hosted) return;
    return link.subscribe(() => {
      if (link.snapshot() === 'connected') retry((n) => n + 1);
    });
  }, [link, status]);

  return (
    <Box sx={{ position: 'absolute', inset: '0 0 64px', display: 'grid', placeItems: 'center' }}>
      {status !== 'ready' && (frame || poster ? (
        <Box component="img" src={frame || poster} alt="" draggable={false}
          sx={{ width: '100%', height: '100%', objectFit: 'contain', position: 'absolute', pointerEvents: 'none' }} />
      ) : status === 'loading' ? (
        <Skeleton variant="rounded" height={142} width={142} sx={{ borderRadius: '50%' }} />
      ) : <MotorIcon size={56} />)}
      <canvas
        ref={canvas}
        aria-label={name + ' 设备三维预览'}
        data-preview-ready={status === 'ready'}
        data-model-source={url}
        draggable={false}
        style={{
          position: 'absolute', inset: 0, width: '100%', height: '100%', touchAction: 'pan-y',
          opacity: status === 'ready' ? 1 : 0, cursor: status === 'ready' ? 'grab' : 'pointer',
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          moved.current = false;
          if (status !== 'ready') return;
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, ...camera.current };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start || start.id !== event.pointerId) return;
          const dx = event.clientX - start.x, dy = event.clientY - start.y;
          if (!moved.current && Math.hypot(dx, dy) < 5) return;
          moved.current = true;
          event.currentTarget.style.cursor = 'grabbing';
          camera.current = {
            azimuth: start.azimuth - dx * 0.012,
            elevation: Math.min(1.54, Math.max(0.025, start.elevation + dy * 0.009)),
          };
          redraw.current();
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.id === event.pointerId) {
            drag.current = null;
            event.currentTarget.style.cursor = 'grab';
          }
        }}
        onClick={(event) => {
          if (moved.current) {
            event.stopPropagation();
            moved.current = false;
          }
        }}
      />
    </Box>
  );
}
