import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import webpack from 'webpack';

const directory = fileURLToPath(new URL('.', import.meta.url));

export default {
  mode: 'development',
  context: directory,
  entry: './src/host-entry.js',
  devtool: false,
  output: {
    path: resolve(directory, '../../../.browser-test/module-federation-host'),
    filename: 'host.js',
    publicPath: 'auto',
    uniqueName: 'fmrModuleFederationHost',
    clean: true,
  },
  optimization: {
    minimize: false,
    runtimeChunk: false,
    splitChunks: false,
  },
  plugins: [
    new webpack.container.ModuleFederationPlugin({
      name: 'fmrBrowserHost',
      shared: {
        'fmr-shared': {
          import: './src/host-shared.js',
          singleton: true,
          version: '2.0.0',
          requiredVersion: false,
        },
      },
    }),
  ],
};
