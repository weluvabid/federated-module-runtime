import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { 'module-federation-host': 'browser-tests/module-federation-host.ts' },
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
