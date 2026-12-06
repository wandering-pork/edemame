import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  test: {
    environment: 'node',
    // The default pattern (src/ only) plus the root-level api/ serverless functions' tests.
    include: ['**/*.{test,spec}.?(c|m)[jt]s?(x)', '../api/**/*.test.ts'],
  },
});
