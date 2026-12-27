// test/record-teacher.config.js — Конфиг для записи видеоинструкций
'use strict';
const { defineConfig } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const portFile = path.join(__dirname, '.test-port');
const port = fs.existsSync(portFile) ? fs.readFileSync(portFile, 'utf8').trim() : '3000';
process.env.NODE_ENV = 'development';

module.exports = defineConfig({
  testDir: path.join(__dirname),
  testMatch: '**/record-teacher.e2e.test.js',
  timeout: 60_000, // больше времени на паузы
  expect: { timeout: 5000 },
  fullyParallel: false,
  forbidOnly: false,
  retries: 0,
  workers: 1,
  outputDir: path.join(__dirname, 'test-results-record'),
  reporter: [['list'], ['html', { open: 'never' }]],
  globalSetup: './global-setup.e2e.js',
  globalTeardown: './global-teardown.e2e.js',
  use: {
    baseURL: `http://localhost:${port}`,
    video: 'on',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    headless: true,
    browserName: 'chromium',
    slowMo: 400, // медленнее чем раньше
    viewport: { width: 1280, height: 900 },
  },
  projects: [{ name: 'record', testMatch: '**/record-teacher.e2e.test.js' }],
});
