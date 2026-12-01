import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/container',
  outputDir: './.local/m8-playwright/results',
  timeout: 240_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['line'], ['html', { outputFolder: '.local/m8-playwright/report', open: 'never' }]],
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'container-chromium', use: { browserName: 'chromium' } },
    { name: 'container-firefox', use: { browserName: 'firefox' } },
    { name: 'container-webkit', use: { browserName: 'webkit' } },
  ],
});
