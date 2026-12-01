import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: '/reader/',
  publicDir: false,
  build: {
    outDir: fileURLToPath(new URL('../android/app/src/main/assets/reader', import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 1000,
    rolldownOptions: {
      input: {
        index: fileURLToPath(new URL('./android-reader.html', import.meta.url)),
      },
    },
  },
});
