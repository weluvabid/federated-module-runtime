import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { vue34: 'browser-tests/fixtures/independent/vue34/app.ts' },
  format: ['esm'],
  platform: 'browser',
  target: 'es2022',
  bundle: true,
  splitting: false,
  dts: false,
  sourcemap: true,
  clean: false,
  outDir: '.browser-test/independent',
});
