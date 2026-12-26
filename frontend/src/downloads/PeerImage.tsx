import * as Effect from 'effect/Effect';
import {attempt} from '../core/tasks';
import {useServices} from '../ui/Application';
import {ResourceLink} from './connection';
import { useEffect, useState } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogTitle,
  DialogContent,
  Link,
  LinearProgress,
  Alert,
} from '@mui/material';
import { posterURL } from './covers';
import {useCovers} from './useCovers';
import { hosted } from './peer';

function Image({ url, name, compact = false }: { url: string; name: string; compact?: boolean }) {
  const app = useServices();
  const poster = posterURL(useCovers(), url);
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!hosted) return;
    setError('');
    setSrc('');
    const image = Effect.scoped(Effect.gen(function*() {
      const link = yield* ResourceLink;
      const data = yield* link.bytes(url, {limit: 16 * 1024 * 1024});
      const type = url.endsWith('.png') ? 'image/png' : url.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
      const object = yield* Effect.acquireRelease(
        attempt(() => URL.createObjectURL(new Blob([data], {type}))),
        href => Effect.sync(() => URL.revokeObjectURL(href)),
      );
      setSrc(object);
      yield* Effect.never;
    }));
    return app.observe(image, {success: () => {}, failure: error => setError(error.message)});
  }, [app, url, round]);
  return (
    <>
      {src || poster ? (
        <Box
          component="img"
          src={src || poster}
          alt={name}
          draggable={false}
          sx={{
            display: 'block',
            width: '100%',
            maxHeight: compact ? 300 : undefined,
            objectFit: 'contain',
            background: '#fff',
            borderRadius: 2,
          }}
        />
      ) : (
        !error && <LinearProgress />
      )}
      {error && (
        <Alert severity="warning" action={<Button onClick={() => setRound((n) => n + 1)}>重试</Button>}>
          {error}
        </Alert>
      )}
    </>
  );
}

export function ProductImage({ url, name }: { url: string; name: string }) {
  return <Image key={url} url={url} name={name} compact />;
}
export function ProductDocument({ url, label }: { url: string; label: string }) {
  const [open, setOpen] = useState(false);
  if (!hosted || !url.startsWith('/assets/'))
    return (
      <Link href={url} target="_blank" rel="noreferrer">
        {label}
      </Link>
    );
  return (
    <>
      <Link component="button" sx={{ textAlign: 'left' }} onClick={() => setOpen(true)}>
        {label}
      </Link>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        fullWidth
        maxWidth="md"
        aria-label={label}
        slotProps={{ paper: { sx: { height: 'min(720px,90dvh)', borderRadius: '12px' } } }}
      >
        <DialogTitle>{label}</DialogTitle>
        <DialogContent dividers>{open && <Image url={url} name={label} />}</DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>关闭</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
