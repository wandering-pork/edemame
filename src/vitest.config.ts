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
    // Vitest runs from src/, so tests for the root-level api/ functions and scripts/ need adding explicitly.
    include: ['**/*.{test,spec}.?(c|m)[jt]s?(x)', '../api/**/*.test.ts', '../scripts/**/*.test.ts'],
  },
});
