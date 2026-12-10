import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const webDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: '@fleetpulse/shared/operational-kpis',
        replacement: path.resolve(webDir, '../../packages/shared/src/domain/operational-kpis.ts'),
      },
      {
        find: '@fleetpulse/shared/decision-value',
        replacement: path.resolve(webDir, '../../packages/shared/src/domain/decision-value.ts'),
      },
    ],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
});
