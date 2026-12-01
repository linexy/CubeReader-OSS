import { test as base } from '@playwright/test';
import { startPreview } from './preview';

/** Synchronizing notebooks require a fresh server as well as a fresh browser profile. */
export const test = base.extend({
  baseURL: async ({ browserName: _browserName }, use) => {
    const preview = await startPreview();
    try {
      await use(preview.origin);
    } finally {
      await preview.dispose();
    }
  },
});
