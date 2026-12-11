import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { compile, VERSION } from 'svelte/compiler';

const fixtureDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(fixtureDirectory, '../../../..');

if (VERSION !== '5.0.0') {
  throw new Error(`Expected the Svelte 5.0.0 fixture compiler, but resolved ${VERSION}`);
}

await build({
  entryPoints: {
    svelte50: resolve(fixtureDirectory, 'app.ts'),
  },
  outdir: resolve(repositoryRoot, '.browser-test/independent'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  sourcemap: true,
  plugins: [
    {
      name: 'svelte-5.0-compiler',
      setup(buildContext) {
        buildContext.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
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
