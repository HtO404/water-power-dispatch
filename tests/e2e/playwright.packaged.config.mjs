import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
fs.mkdirSync(path.join(root, 'tests', 'tmp'), { recursive: true });

// 打包成品页面验收：先 npm run pack:dir 生成 release/win-unpacked，再运行本配置。
export default defineConfig({
  testDir: here,
  testMatch: ['packaged.spec.mjs'],
  fullyParallel: false,
  workers: 1,
  timeout: 240000,
  expect: { timeout: 15000 },
  outputDir: path.join(root, 'tests', 'tmp', 'test-results-packaged'),
  reporter: [
    ['list'],
    ['json', { outputFile: path.join(root, 'tests', 'tmp', 'e2e-packaged-report.json') }]
  ],
  use: { trace: 'off' }
});
