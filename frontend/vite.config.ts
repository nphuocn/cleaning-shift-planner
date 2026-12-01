import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Declared locally so the config typechecks without pulling in @types/node
// just for one environment lookup.
declare const process: { env: Record<string, string | undefined> };

/**
 * Two build modes:
 *
 *   default  - talks to the PHP API (proxied in dev so the browser sees one origin)
 *   demo     - `vite build --mode demo` defines __DEMO_MODE__ = true (below),
 *              which makes src/api/index.ts swap the HTTP client for the
 *              in-browser mock backend. That is what the
 *              hosted, zero-install demo is built from.
 */
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: './',
  define: {
    __DEMO_MODE__: JSON.stringify(mode === 'demo'),
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET ?? 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: mode !== 'demo',
    chunkSizeWarningLimit: 900,
  },
}));
