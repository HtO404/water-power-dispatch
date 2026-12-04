import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['tests/web/**/*.test.{js,jsx}'],
    setupFiles: ['tests/web/setup.js'],
    // 测试产生的中间产物统一放 tests/tmp，最后只保留报告
    coverage: {
      provider: 'v8',
      reportsDirectory: 'tests/tmp/coverage-web',
      include: ['web/src/**/*.{js,jsx}'],
      exclude: ['web/src/main.jsx']
    }
  }
});
