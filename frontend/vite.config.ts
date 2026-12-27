import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { memberStyle, openingPage, openingStyles } from './site-entry';
import manifest from '../deploy/resources/catalog.json';
import heavy106 from '../configs/robots/assembly27-1.0.6.json';
import heavy107 from '../configs/robots/assembly27.json';

// Vite checks both the physical path and the raw import ID in dev and Vitest.
// Only these three public installer sources belong to the browser build.
const enrollmentSources=['lan.py','enroll.py','enroll.sh'].flatMap(name=>{
  const file='../services/arena-agent/'+name;
  return [file,file+'?raw'];
});

// Compatibility for older catalog servers. Only public feedback fields cross
// the build boundary. A current catalog (including an empty object) wins.
const legacyFeedback = [heavy106,heavy107].flatMap(robot =>
  robot.hardware.devices.motors.flatMap(motor=>{
    if (!motor.protocol_config) return [];
    const {master_id,position_range_rad,velocity_range_rad_s}=motor.protocol_config;
    const {bus,id,joint,model,name}=motor;
    return [{robot:robot.id+':'+robot.version,bus,id,joint,model,name,
      feedback:{master_id,position_range_rad,velocity_range_rad_s}}];
  }));


// Browser builds only need the web assets. Keep host paths and Webots meshes out.
const previewPackages = manifest.packages
  .map(({ id, name, category, version, files }) => ({
    id,
    name,
    category,
    version,
    files: files
      .filter((file) => file.path.startsWith('frontend/dist/'))
      .map(({ path, size, sha256 }) => ({ url: path.slice('frontend/dist'.length), size, sha256 })),
  }))
  .filter((pack) => pack.files.length);

export default defineConfig(({ mode }) => {
  const site = mode === 'site';
  return {
    define: { __ARENA_LEGACY_FEEDBACK__: JSON.stringify(legacyFeedback), __ARENA_FILE_CATALOG__: JSON.stringify(site ? [] : previewPackages) },
    plugins: [
      react(),
      site && {
        name: 'arena-site-entry',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === './local-agents') return '\0arena:no-local-agent';
          if (id === './worker-files' && importer?.endsWith('/simulation/engine.ts'))
            return this.resolve('./site-files', importer);
          return id === './local-thumbnails' ? '\0arena:no-static-covers' : null;
        },
        load(id) {
          if (id === '\0arena:no-local-agent') return 'export const previewAgent = () => undefined';
          return id === '\0arena:no-static-covers' ? 'export const localThumbnails = {}, localDevicePreviews = {}' : null;
        },
        transformIndexHtml: {
          order: 'pre',
          handler: (html) => html.replace('/src/main.tsx', '/src/site.tsx'),
        },
      },
      site && {
        name: 'arena-site-startup',
        transformIndexHtml: {
          order: 'post',
          handler(html, { bundle }) {
            // The gateway only activates these hints for an authorized member.
            const hints = Object.keys(bundle ?? {}).flatMap((file) => {
              if (/^site-app\/Workspace-[\w-]+\.js$/.test(file))
                return ['<link rel="modulepreload" crossorigin href="/' + file + '">'];
              if (/^site-ui\/Workspace-[\w-]+\.css$/.test(file))
                return ['<link rel="preload" as="style" href="/' + file + '">'];
              return [];
            });
            const state = '<script type="application/json" id="arena-session"><!--arena-session--></script>';
            return html
              .replace('</head>', openingStyles + '<!--arena-preload:' + memberStyle + hints.join('') + ':arena-preload--></head>')
              .replace('<div id="root"></div>', state + '<div id="root">' + openingPage + '</div>');
          },
        },
      },
    ],
    // Only the sign-in entry and theme are public. The resource index and
    // images come from the appliance over the authenticated direct peer.
    build: site
      ? {
          outDir: 'dist-site',
          copyPublicDir: false,
          rollupOptions: {
            output: {
              entryFileNames: 'site-ui/[name]-[hash].js',
              chunkFileNames: 'site-app/[name]-[hash].js',
              assetFileNames: (asset) =>
                asset.names.some((name) => name.endsWith('.css'))
                  ? 'site-ui/[name]-[hash][extname]'
                  : 'site-app/[name]-[hash][extname]',
            },
          },
        }
      : undefined,
    optimizeDeps: { include: ['@xterm/xterm', '@xterm/addon-fit'] },
    server: {
      fs: { allow: ['.', ...enrollmentSources] },
      proxy: { '/api/v1/resources': 'http://127.0.0.1:17901', '/api': { target: 'http://127.0.0.1:17900' } },
    },
    test: {
      alias: {
        '@': decodeURIComponent(new URL('./src', import.meta.url).pathname).replace(/^\/(?=[a-z]:\/)/i, ''),
      },
      projects: ['unit', 'components', 'integration'].map((name) => ({
        extends: true as const,
        test: {
          name,
          include: ['tests/' + name + '/**/*.test.{ts,tsx}'],
          environment: name === 'unit' ? 'node' : 'jsdom',
          setupFiles: name === 'unit' ? [] : ['./tests/setup/dom.ts'],
        },
      })),
    },
  };
});
