import { hosted, peer } from './peer';

// Use the same authenticated connection for direct and site transport of
// edge manifests, CAD uploads, new workspace models and simulation output.
export async function resourceResponse(path: string, options: RequestInit = {}): Promise<Response> {
  if (!hosted) return fetch(path, options);
  const { body, signal } = options;
  const data = await peer.buffer(path, {
    signal: signal ?? undefined,
    upload: body instanceof File ? body : undefined,
    simulation: typeof body === 'string' ? JSON.parse(body) : undefined,
  });
  return new Response(data);
}
