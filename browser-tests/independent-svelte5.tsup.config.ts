import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { compile } from 'svelte/compiler';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { svelte5: 'browser-tests/fixtures/independent/svelte5/app.ts' },
  format: ['esm'],
  platform: 'browser',
  target: 'es2022',
  bundle: true,
  splitting: false,
  dts: false,
  sourcemap: true,
  clean: false,
  outDir: '.browser-test/independent',
  esbuildPlugins: [
    {
      name: 'svelte-compiler',
      setup(build) {
        build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
          const source = await readFile(path, 'utf8');
          const result = compile(source, {
            filename: path,
            generate: 'client',
            dev: false,
          });

          return {
            contents: result.js.code,
            loader: 'js',
            resolveDir: dirname(path),
          };
        });
      },
    },
  ],
});
