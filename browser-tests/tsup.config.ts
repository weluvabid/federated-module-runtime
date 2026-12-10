import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { fixture: 'browser-tests/fixture.ts' },
  format: ['iife'],
  globalName: 'FMRBrowserFixture',
  platform: 'browser',
  target: 'es2022',
  bundle: true,
  splitting: false,
  dts: false,
  sourcemap: true,
  clean: true,
  outDir: '.browser-test',
});
