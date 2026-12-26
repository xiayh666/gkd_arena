// These immutable URLs resolve only for workspace accounts. The site build
// never imports the generated JS, even on a private development machine.
import manifest from '../../../deploy/site/simulation.json';

export const controllers = manifest.controllers;
export function workerURL(name: keyof typeof manifest.workers) {
  return '/site-app/arena-' + name + '-' + manifest.workers[name] + '.js';
}
