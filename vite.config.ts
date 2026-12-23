import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vitest/config';

const cesiumStamp = fileURLToPath(new URL('./public/cesium/.cesium-version', import.meta.url));

/**
 * Fails fast with a clear message when the Cesium static assets are missing.
 * `npm run dev` and `npm run build` copy them automatically (predev/prebuild);
 * this only triggers when Vite is started directly.
 */
function requireCesiumAssets(): Plugin {
  return {
    name: 'sky-cordon:require-cesium-assets',
    buildStart() {
      if (!existsSync(cesiumStamp)) {
        this.error('public/cesium is missing. Run "npm run copy-cesium" (npm run dev/build do it automatically).');
      }
    },
  };
}

export default defineConfig(({ mode }) => ({
  // Relative base: the built app must work from any path and from the Android
  // asset origin (https://appassets.androidplatform.net/assets/www/index.html).
  base: './',
  plugins: mode === 'test' ? [] : [requireCesiumAssets()],
  oxc: {
    jsx: { runtime: 'automatic', importSource: 'preact' },
  },
  build: {
    target: 'es2022',
    // CesiumJS is one large chunk (about 5 MB before gzip); that is expected.
    chunkSizeWarningLimit: 8000,
    assetsInlineLimit: 4096,
    sourcemap: false,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
}));
