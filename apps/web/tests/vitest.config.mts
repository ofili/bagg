import { defineConfig } from 'vitest/config';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const configDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: { alias: { '@': resolve(configDir, '../src') } },
  test: {
    environment: 'jsdom',
    root: configDir,
    setupFiles: [resolve(configDir, 'setup.ts')],
    include: ['**/*.test.tsx'],
  },
});
