import {vi} from 'vitest';

export function menuDevice(width = 800, coarse = false) {
  const changes = new EventTarget();
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    get matches() {
      const limit = media.match(/max-width:\s*(\d+)px/);
      return (!!limit && width <= Number(limit[1])) || (coarse && /pointer:\s*coarse/.test(media));
    },
    addEventListener:changes.addEventListener.bind(changes),
    removeEventListener:changes.removeEventListener.bind(changes),
  }));
  return (next: number) => {
    width = next;
    changes.dispatchEvent(new Event('change'));
  };
}
