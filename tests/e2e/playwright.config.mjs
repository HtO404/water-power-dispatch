import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
fs.mkdirSync(path.join(root, 'tests', 'tmp'), { recursive: true });

// 页面级验收（开发构建）：playwright test --config tests/e2e/playwright.config.mjs
// 需要先 npm run build && npm run build:bundle；npm run test:e2e 已串联。
export default defineConfig({
  testDir: here,
  testMatch: ['onnx.spec.mjs'],
  outputDir: path.join(root, 'tests', 'tmp', 'test-results'),
  fullyParallel: false,
  workers: 1,
  timeout: 240000,
  expect: { timeout: 15000 },
  reporter: [
    ['list'],
    ['json', { outputFile: path.join(root, 'tests', 'tmp', 'e2e-report.json') }]
  ],
  use: { trace: 'off' }
});
