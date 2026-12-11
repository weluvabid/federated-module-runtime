import { defineConfig, type Plugin } from 'vite';
import { compile } from 'svelte/compiler';

function svelteCompiler(dev: boolean): Plugin {
  return {
    name: 'fmr-svelte-compiler',
    enforce: 'pre',
    transform(code, id) {
      const filename = id.slice(0, id.indexOf('?') < 0 ? id.length : id.indexOf('?'));

      if (!filename.endsWith('.svelte')) {
        return null;
      }

      const result = compile(code, {
        filename,
        generate: 'client',
        dev,
      });

      return {
        code: result.js.code,
        map: result.js.map,
      };
    },
  };
}

const repository = process.env['GITHUB_REPOSITORY'];
const repositoryName = repository?.split('/')[1] ?? 'federated-module-runtime';
const base = process.env['FMR_PAGES_BUILD'] === 'true' ? `/${repositoryName}/` : './';

export default defineConfig(({ command }) => ({
  base,
  plugins: [svelteCompiler(command === 'serve')],
  build: {
    target: 'es2022',
    sourcemap: true,
    emptyOutDir: true,
  },
}));
