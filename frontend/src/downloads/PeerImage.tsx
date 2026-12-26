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
import { posterURL, useCovers } from './covers';
import { hosted, peer } from './peer';

function Image({ url, name, compact = false }: { url: string; name: string; compact?: boolean }) {
  const poster = posterURL(useCovers(), url);
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!hosted) return;
    const ctl = new AbortController();
    let object = '';
    setError('');
    setSrc('');
    void peer
      .buffer(url, { signal: ctl.signal, limit: 16 * 1024 * 1024 })
      .then((data) => {
        if (ctl.signal.aborted) return;
        object = URL.createObjectURL(
          new Blob([data], {
            type: url.endsWith('.png') ? 'image/png' : url.endsWith('.webp') ? 'image/webp' : 'image/jpeg',
          }),
        );
        setSrc(object);
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(e.message);
      });
    return () => {
      ctl.abort();
      if (object) URL.revokeObjectURL(object);
    };
  }, [url, round]);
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
