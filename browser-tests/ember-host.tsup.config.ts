import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { 'ember-host': 'browser-tests/ember-host.ts' },
  format: ['esm'],
  platform: 'browser',
  target: 'es2022',
  bundle: true,
  splitting: false,
  dts: false,
  sourcemap: true,
  clean: false,
  outDir: '.browser-test',
});
