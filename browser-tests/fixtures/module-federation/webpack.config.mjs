import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import webpack from 'webpack';

const directory = fileURLToPath(new URL('.', import.meta.url));

export default {
  mode: 'development',
  context: directory,
  entry: './src/index.js',
  devtool: false,
  output: {
    path: resolve(directory, '../../../.browser-test/module-federation'),
    filename: '[name].js',
    publicPath: 'auto',
    uniqueName: 'fmrModuleFederationRemote',
    clean: true,
  },
  optimization: {
    minimize: false,
    runtimeChunk: false,
    splitChunks: false,
  },
  plugins: [
    new webpack.container.ModuleFederationPlugin({
      name: 'fmrCatalogRemote',
      filename: 'remoteEntry.js',
      exposes: {
        './catalog-v1': './src/catalog-v1.js',
        './catalog-v2': './src/catalog-v2.js',
      },
      shared: {
        'fmr-shared': {
          import: './src/remote-shared.js',
          singleton: true,
          version: '1.0.0',
          requiredVersion: false,
        },
      },
    }),
  ],
};
