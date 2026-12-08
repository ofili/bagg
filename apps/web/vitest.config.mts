import path from 'node:path';

import { defineConfig } from 'vitest/config';

/*
 * Unit and component tests for the web app. Run with `pnpm test`
 * (or `pnpm --filter @bagg/web test`). Browser journeys stay in /e2e.
 *
 * jsdom is the default environment. Files that need Node APIs (the edge
 * middleware, the service worker) opt in with a `// @vitest-environment node`
 * comment at the top.
 */
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
    css: false,
    // Two suites round-trip 100k amounts; 5s is tight when the machine is busy.
    testTimeout: 15_000,
    // Every test starts with real globals again (fetch, timers, location).
    unstubGlobals: true,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      // Route files are covered by the Playwright suite in /e2e.
      exclude: ['src/app/**', 'src/**/*.d.ts'],
      reporter: ['text-summary', 'html'],
    },
  },
});
