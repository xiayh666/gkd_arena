// Recreate the small first frames displayed while the interactive model loads.
// Uses the directory renderer and local preview files, with no running site.
import { chromium } from 'playwright';
import { build } from 'vite';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(process.argv[2] || join(root, 'src/downloads/device-previews'));
const dest = resolve(process.argv[3] || join(root, 'src/downloads/thumbnails'));
const files = (await readdir(src)).filter((name) => /^[a-zA-Z0-9_-]+\.glb$/.test(name)).sort();
if (!files.length) throw Error('Generate the device previews before capturing posters.');
const bundle = await build({
  configFile: false,
  root,
  logLevel: 'error',
  build: {
    write: false,
    lib: { entry: join(root, 'src/devices/device-card-renderer.ts'), formats: ['es'] },
  },
});
const js = [bundle].flat()[0].output.find((file) => file.type === 'chunk' && file.isEntry).code;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--enable-unsafe-swiftshader'],
});
try {
  await mkdir(dest, { recursive: true });
  const page = await browser.newPage();
  await page.route('**/*', (route) => route.abort());
  await page.evaluate(async (code) => {
    window.renderer = await import(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  }, js);
  for (const file of files) {
    const model = await readFile(join(src, file));
    const image = await page.evaluate(async (text) => {
      const data = Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0)).buffer;
      const card = await window.renderer.prepareCard(data, new AbortController().signal);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 384;
      card.draw(canvas.getContext('2d'), Math.atan2(-1.4, 1.1), 0.47);
      const url = canvas.toDataURL('image/webp', 0.8);
      card.dispose();
      return url.split(',')[1];
    }, model.toString('base64'));
    await writeFile(join(dest, 'preview-' + file.replace(/\.glb$/, '.webp')), Buffer.from(image, 'base64'));
  }
  console.log('Rendered', files.length, 'device covers');
} finally {
  await browser.close();
}
