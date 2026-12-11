import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineConfig } from 'tsup';

const fixtureRequire = createRequire(new URL('./package.json', import.meta.url));
const compilerPath = fixtureRequire.resolve('svelte/compiler');
const compiler = import(pathToFileURL(compilerPath).href);

export default defineConfig({
  entry: { svelte50: 'browser-tests/fixtures/independent/svelte50/app.ts' },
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
      name: 'svelte-5.0-compiler',
      setup(build) {
        build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
          const [{ compile, VERSION }, source] = await Promise.all([
            compiler,
            readFile(path, 'utf8'),
          ]);

          if (VERSION !== '5.0.0') {
            throw new Error(
              `Expected the Svelte 5.0.0 fixture compiler, but resolved ${VERSION} from '${compilerPath}'`,
            );
          }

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
