import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: 'tests/frontend', testMatch: '*.test.tsx', workers: 2, timeout: 15000 });
