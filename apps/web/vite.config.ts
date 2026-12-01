import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';

const packageMetadata = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string; releaseTag?: string };
const appVersion = packageMetadata.releaseTag ?? `v${packageMetadata.version}`;

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src/pwa',
      filename: 'sw.ts',
      injectRegister: null,
      registerType: 'prompt',
      manifest: {
        id: '/',
        name: 'CubeReader 书架',
        short_name: 'CubeReader',
        description: '你的书库',
        lang: 'zh-CN',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#ffffff',
        icons: [
          {
            src: '/app-icon-41187403e0-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/app-icon-41187403e0-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
        ],
      },
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest,woff2}', 'assets/fonts/*.txt'],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        manifestTransforms: [
          async (entries) => ({
            manifest: await Promise.all(
              entries.map(async (entry) => ({
                ...entry,
                integrity: `sha256-${createHash('sha256')
                  .update(await readFile(new URL(entry.url, new URL('./dist/', import.meta.url))))
                  .digest('base64')}`,
              })),
            ),
            warnings: [],
          }),
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __BUILD_ID__: JSON.stringify(`${appVersion}-${process.env.BUILD_REVISION || Date.now()}`),
  },
  server: { port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8787' } },
  build: {
    sourcemap: true,
    chunkSizeWarningLimit: 650,
    manifest: mode === 'reader-test',
    rolldownOptions: {
      input:
        mode === 'reader-test'
          ? {
              app: fileURLToPath(new URL('./index.html', import.meta.url)),
              'reader-harness': fileURLToPath(
                new URL('../../tests/helpers/reader-harness.ts', import.meta.url),
              ),
              'sync-harness': fileURLToPath(
                new URL('../../tests/helpers/sync-harness.ts', import.meta.url),
              ),
            }
          : fileURLToPath(new URL('./index.html', import.meta.url)),
    },
  },
}));
