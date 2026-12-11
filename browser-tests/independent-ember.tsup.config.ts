import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { ember: 'browser-tests/fixtures/independent/ember/app.ts' },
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
