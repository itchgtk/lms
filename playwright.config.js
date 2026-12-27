// @ts-check
const { defineConfig, devices } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const portFile = path.join(__dirname, 'test', '.test-port');
const port = fs.existsSync(portFile) ? fs.readFileSync(portFile, 'utf8').trim() : '3000';
process.env.NODE_ENV = 'development';

module.exports = defineConfig({
  testDir: './test',
  testMatch: '**/*.e2e.test.js',
  timeout: 30_000,
  expect: { timeout: 5000 },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: 'html',
  globalSetup: './test/global-setup.e2e.js',
  globalTeardown: './test/global-teardown.e2e.js',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'on-first-retry',
    screenshot: 'on',
    video: 'on',
    screenshotMode: 'full-page',
    videoRetryCount: 1,
    headless: true,
    browserName: 'chromium',
  },
  projects: [{ name: 'e2e', testMatch: /.*\.e2e\.test\.js/ }],
});
