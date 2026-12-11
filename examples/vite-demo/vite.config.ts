import { defineConfig, type Plugin } from 'vite';
import { compile } from 'svelte/compiler';
import tailwindcss from '@tailwindcss/vite';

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

function inlineCssAssets(): Plugin {
  return {
    name: 'fmr-inline-css-assets',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const htmlAsset = Object.values(bundle).find(
        (output) => output.type === 'asset' && output.fileName.endsWith('.html'),
      );

      if (!htmlAsset || htmlAsset.type !== 'asset' || typeof htmlAsset.source !== 'string') {
        this.error('Expected the Vite build to emit an HTML asset.');
      }

      const cssAssets = Object.values(bundle).filter(
        (output) => output.type === 'asset' && output.fileName.endsWith('.css'),
      );

      if (cssAssets.length === 0) {
        this.error('Expected the Vite build to emit a CSS asset to inline.');
      }

      let html = htmlAsset.source;
      let inlinedCount = 0;

      for (const asset of cssAssets) {
        if (asset.type !== 'asset') {
          continue;
        }

        const css = (
          typeof asset.source === 'string' ? asset.source : new TextDecoder().decode(asset.source)
        ).replace(/\n?\/\*# sourceMappingURL=[^*]+\*\//g, '');

        const stylesheetPattern = /<link\b[^>]*>/gi;

        html = html.replace(stylesheetPattern, (tag) => {
          const relation = tag.match(/\brel=["']([^"']+)["']/i)?.[1];
          const href = tag.match(/\bhref=["']([^"']+)["']/i)?.[1];

          if (relation !== 'stylesheet' || !href?.includes(asset.fileName)) {
            return tag;
          }

          inlinedCount += 1;

          return `<style data-fmr-inline-css>\n${css}\n</style>`;
        });

        delete bundle[asset.fileName];

        const sourceMapName = `${asset.fileName}.map`;

        if (bundle[sourceMapName]?.type === 'asset') {
          delete bundle[sourceMapName];
        }
      }

      if (inlinedCount !== cssAssets.length) {
        this.error(
          `Inlined ${inlinedCount} of ${cssAssets.length} CSS assets; every emitted stylesheet must be linked from the HTML entry.`,
        );
      }

      htmlAsset.source = html;
    },
  };
}

const repository = process.env['GITHUB_REPOSITORY'];
const repositoryName = repository?.split('/')[1] ?? 'federated-module-runtime';
const base = process.env['FMR_PAGES_BUILD'] === 'true' ? `/${repositoryName}/` : './';

export default defineConfig(({ command }) => ({
  base,
  plugins: [tailwindcss(), svelteCompiler(command === 'serve'), inlineCssAssets()],
  build: {
    target: 'es2022',
    cssCodeSplit: false,
    sourcemap: true,
    emptyOutDir: true,
  },
}));
