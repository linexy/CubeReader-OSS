import { defineConfig } from 'tsup';
import { cp } from 'node:fs/promises';

export default defineConfig({
  entry: {
    main: 'src/main.ts',
    maintenance: 'src/maintenance.ts',
    'epub/worker': 'src/epub/worker.ts',
  },
  format: ['esm'],
  target: 'node22',
  splitting: false,
  sourcemap: true,
  clean: true,
  noExternal: ['@cubereader/shared'],
  onSuccess: async () => {
    await cp('src/db/migrations', 'dist/migrations', { recursive: true });
  },
});
